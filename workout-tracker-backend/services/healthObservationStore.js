const crypto = require("node:crypto");

const SUPPORTED_METRICS = Object.freeze({
  hrv_sdnn: "ms",
  resting_heart_rate: "bpm",
  respiratory_rate: "breaths/min",
  body_mass: "kg",
});
const SLEEP_CATEGORIES = new Set([
  "in_bed",
  "awake",
  "asleep_unspecified",
  "asleep_core",
  "asleep_deep",
  "asleep_rem",
]);
const ASLEEP_CATEGORIES = new Set(["asleep_unspecified", "asleep_core", "asleep_deep", "asleep_rem"]);

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function (error) {
    if (error) return reject(error);
    resolve(this);
  }));
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) =>
    error ? reject(error) : resolve(row)));
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) =>
    error ? reject(error) : resolve(rows)));
}

async function initialize(db) {
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE IF NOT EXISTS health_provider_states (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      upload_enabled INTEGER NOT NULL DEFAULT 0 CHECK (upload_enabled IN (0,1)),
      coaching_share_enabled INTEGER NOT NULL DEFAULT 0 CHECK (coaching_share_enabled IN (0,1)),
      sync_epoch TEXT NOT NULL,
      latest_successful_import TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, provider)
    );
    CREATE TABLE IF NOT EXISTS health_observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      metric TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      timezone TEXT,
      value REAL,
      unit TEXT,
      category TEXT,
      source_name TEXT NOT NULL,
      source_bundle_identifier TEXT NOT NULL,
      source_version TEXT,
      imported_at TEXT NOT NULL,
      UNIQUE(user_id, provider, external_id)
    );
    CREATE INDEX IF NOT EXISTS health_observations_user_metric_time_idx
      ON health_observations(user_id, metric, start_at, end_at);
    CREATE INDEX IF NOT EXISTS health_observations_user_provider_idx
      ON health_observations(user_id, provider);
    CREATE TABLE IF NOT EXISTS health_observation_tombstones (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      reason TEXT NOT NULL CHECK (reason IN ('delete','provider_delete')),
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (user_id, provider, external_id)
    );
  `, (error) => error ? reject(error) : resolve()));
  return true;
}

function validProvider(provider) {
  return typeof provider === "string" && /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.test(provider);
}

function validExternalId(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 256 &&
    !value.includes("\u0000");
}

function validTimestamp(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  if (!validDate(value.slice(0, 10))) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().length > 0;
}

function validTimezone(value) {
  if (value === null) return true;
  if (typeof value !== "string" || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

function validateSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const name = source.name;
  const bundle = source.bundle_identifier;
  const version = source.version;
  if (typeof name !== "string" || name.length < 1 || name.length > 500 ||
      typeof bundle !== "string" || bundle.length < 1 || bundle.length > 500 ||
      (version !== undefined && version !== null &&
        (typeof version !== "string" || version.length > 500))) return null;
  return { name, bundle, version: version ?? null };
}

function validateObservation(observation) {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    return { error: "observation must be an object" };
  }
  if (!validExternalId(observation.external_id)) return { error: "Invalid external_id" };
  if (!validTimestamp(observation.start_at) || !validTimestamp(observation.end_at)) {
    return { error: "Malformed start_at or end_at" };
  }
  if (Date.parse(observation.end_at) < Date.parse(observation.start_at)) {
    return { error: "end_at precedes start_at" };
  }
  if (!validTimezone(observation.timezone ?? null)) return { error: "Invalid timezone" };
  const source = validateSource(observation.source);
  if (!source) return { error: "Invalid source" };
  if (typeof observation.metric !== "string") return { error: "Invalid metric" };

  if (observation.metric === "sleep_analysis") {
    if (observation.category !== undefined && !SLEEP_CATEGORIES.has(observation.category)) {
      return { error: "Unsupported sleep category" };
    }
    if (!SLEEP_CATEGORIES.has(observation.category)) return { error: "Invalid sleep category" };
    if (observation.value !== undefined && observation.value !== null) return { error: "Sleep observations must not include value" };
    if (observation.unit !== undefined && observation.unit !== null) return { error: "Sleep observations must not include unit" };
    return { observation: {
      ...observation,
      timezone: observation.timezone ?? null,
      value: null,
      unit: null,
      category: observation.category,
      source,
    } };
  }
  const unit = SUPPORTED_METRICS[observation.metric];
  if (!unit) return { error: "Unsupported metric" };
  if (observation.unit !== unit) return { error: `Incompatible unit; expected ${unit}` };
  if (observation.category !== undefined && observation.category !== null) {
    return { error: "Numeric observations must not include category" };
  }
  if (typeof observation.value !== "number" || !Number.isFinite(observation.value) || observation.value < 0) {
    return { error: "Invalid numeric value" };
  }
  return { observation: {
    ...observation,
    timezone: observation.timezone ?? null,
    value: observation.value,
    unit,
    category: null,
    source,
  } };
}

async function ensureProviderState(db, userId, provider) {
  await run(db, `
    INSERT INTO health_provider_states (
      user_id, provider, upload_enabled, coaching_share_enabled, sync_epoch, updated_at
    ) VALUES (?, ?, 0, 0, ?, datetime('now'))
    ON CONFLICT(user_id, provider) DO NOTHING
  `, [userId, provider, crypto.randomUUID()]);
  return get(db, `
    SELECT upload_enabled AS uploadEnabled, coaching_share_enabled AS coachingShareEnabled,
      sync_epoch AS syncEpoch, latest_successful_import AS latestSuccessfulImport
    FROM health_provider_states WHERE user_id = ? AND provider = ?
  `, [userId, provider]);
}

async function status(db, userId, provider) {
  const state = await ensureProviderState(db, userId, provider);
  const coverage = await all(db, `
    SELECT metric, COUNT(*) AS count, MAX(end_at) AS latestAt
    FROM health_observations
    WHERE user_id = ? AND provider = ?
    GROUP BY metric ORDER BY metric
  `, [userId, provider]);
  return {
    schema_version: "1.0",
    provider,
    connected: state.uploadEnabled === 1,
    upload_enabled: state.uploadEnabled === 1,
    coaching_share_enabled: state.coachingShareEnabled === 1,
    sync_epoch: state.syncEpoch,
    latest_successful_import: state.latestSuccessfulImport,
    observation_coverage: coverage.map((row) => ({
      metric: row.metric,
      count: row.count,
      latest_at: row.latestAt,
    })),
  };
}

async function consent(db, userId, provider, { upload_enabled, coaching_share_enabled }) {
  const state = await ensureProviderState(db, userId, provider);
  const upload = upload_enabled === undefined ? state.uploadEnabled === 1 : Boolean(upload_enabled);
  const coaching = coaching_share_enabled === undefined
    ? state.coachingShareEnabled === 1
    : Boolean(coaching_share_enabled);
  const epoch = crypto.randomUUID();
  await run(db, `
    UPDATE health_provider_states
    SET upload_enabled = ?, coaching_share_enabled = ?, sync_epoch = ?, updated_at = datetime('now')
    WHERE user_id = ? AND provider = ?
  `, [upload ? 1 : 0, coaching ? 1 : 0, epoch, userId, provider]);
  if (upload) {
    await run(db, `
      DELETE FROM health_observation_tombstones
      WHERE user_id = ? AND provider = ? AND reason = 'provider_delete'
    `, [userId, provider]);
  }
  return status(db, userId, provider);
}

async function withImmediateTransaction(db, operation) {
  await run(db, "BEGIN IMMEDIATE");
  try {
    const result = await operation();
    await run(db, "COMMIT");
    return result;
  } catch (error) {
    await run(db, "ROLLBACK").catch(() => {});
    throw error;
  }
}

function immutableEqual(left, right) {
  const keys = [
    "metric", "start_at", "end_at", "timezone", "value", "unit", "category",
  ];
  if (!keys.every((key) => Object.is(left[key] ?? null, right[key] ?? null))) return false;
  const leftSource = left.source;
  const rightSource = right.source;
  return ["name", "bundle_identifier", "version"].every((key) =>
    Object.is(leftSource?.[key] ?? null, rightSource?.[key] ?? null));
}

async function batch(db, userId, provider, body) {
  if (body.schema_version !== "1.0") throw Object.assign(new Error("Unsupported schema_version"), { status: 400, code: "SCHEMA_VERSION_UNSUPPORTED" });
  if (body.provider !== provider) throw Object.assign(new Error("Provider does not match the request path"), { status: 400, code: "PROVIDER_MISMATCH" });
  if (!Array.isArray(body.events) || body.events.length < 1 || body.events.length > 100) {
    throw Object.assign(new Error("events must contain between 1 and 100 items"), { status: 400, code: "BATCH_LIMIT" });
  }
  const state = await ensureProviderState(db, userId, provider);
  if (state.uploadEnabled !== 1) throw Object.assign(new Error("Health uploads are disabled"), { status: 403, code: "HEALTH_UPLOADS_DISABLED" });
  if (typeof body.sync_epoch !== "string" || body.sync_epoch !== state.syncEpoch) {
    throw Object.assign(new Error("Synchronization epoch is outdated"), { status: 409, code: "SYNC_EPOCH_OUTDATED" });
  }

  return withImmediateTransaction(db, async () => {
    const authoritative = await get(db, `
      SELECT upload_enabled AS uploadEnabled, sync_epoch AS syncEpoch
      FROM health_provider_states WHERE user_id = ? AND provider = ?
    `, [userId, provider]);
    if (!authoritative || authoritative.uploadEnabled !== 1) {
      throw Object.assign(new Error("Health uploads are disabled"), { status: 403, code: "HEALTH_UPLOADS_DISABLED" });
    }
    if (typeof body.sync_epoch !== "string" || body.sync_epoch !== authoritative.syncEpoch) {
      throw Object.assign(new Error("Synchronization epoch is outdated"), { status: 409, code: "SYNC_EPOCH_OUTDATED" });
    }
    const acknowledgements = [];
    const importedAt = new Date().toISOString();
    for (const event of body.events) {
      if (!event || typeof event !== "object" || Array.isArray(event)) {
        throw Object.assign(new Error("Invalid batch event"), { status: 400, code: "INVALID_EVENT" });
      }
      if (event.operation === "delete") {
        if (!validExternalId(event.external_id)) {
          throw Object.assign(new Error("Invalid external_id"), { status: 400, code: "INVALID_EXTERNAL_ID" });
        }
        const existing = await get(db, `
          SELECT id FROM health_observations
          WHERE user_id = ? AND provider = ? AND external_id = ?
        `, [userId, provider, event.external_id]);
        if (existing) await run(db, "DELETE FROM health_observations WHERE id = ?", [existing.id]);
        await run(db, `
          INSERT INTO health_observation_tombstones (user_id, provider, external_id, reason, deleted_at)
          VALUES (?, ?, ?, 'delete', datetime('now'))
          ON CONFLICT(user_id, provider, external_id) DO UPDATE SET deleted_at = deleted_at
        `, [userId, provider, event.external_id]);
        acknowledgements.push({ operation: "delete", external_id: event.external_id, status: "deleted" });
        continue;
      }
      if (event.operation !== "upsert") {
        throw Object.assign(new Error("Unsupported operation"), { status: 400, code: "INVALID_OPERATION" });
      }
      const validated = validateObservation(event.observation);
      if (validated.error) {
        throw Object.assign(new Error(validated.error), { status: 400, code: "INVALID_OBSERVATION" });
      }
      const observation = validated.observation;
      if (observation.external_id !== event.observation.external_id) {
        throw Object.assign(new Error("Invalid external_id"), { status: 400, code: "INVALID_EXTERNAL_ID" });
      }
      const tombstone = await get(db, `
        SELECT 1 AS found FROM health_observation_tombstones
        WHERE user_id = ? AND provider = ? AND external_id = ?
      `, [userId, provider, observation.external_id]);
      if (tombstone) {
        throw Object.assign(new Error("Deleted observation cannot be resurrected"), {
          status: 409, code: "DELETED_OBSERVATION", external_id: observation.external_id,
        });
      }
      const existing = await get(db, `
        SELECT * FROM health_observations
        WHERE user_id = ? AND provider = ? AND external_id = ?
      `, [userId, provider, observation.external_id]);
      const normalized = {
        metric: observation.metric,
        start_at: observation.start_at,
        end_at: observation.end_at,
        timezone: observation.timezone,
        value: observation.value,
        unit: observation.unit,
        category: observation.category,
        source: {
          name: observation.source.name,
          bundle_identifier: observation.source.bundle,
          version: observation.source.version,
        },
      };
      if (existing) {
        const existingNormalized = {
          metric: existing.metric,
          start_at: existing.start_at,
          end_at: existing.end_at,
          timezone: existing.timezone,
          value: existing.value,
          unit: existing.unit,
          category: existing.category,
          source: {
            name: existing.source_name,
            bundle_identifier: existing.source_bundle_identifier,
            version: existing.source_version,
          },
        };
        if (!immutableEqual(normalized, existingNormalized)) {
          throw Object.assign(new Error("Conflicting immutable observation"), {
            status: 409, code: "CONFLICTING_HEALTH_OBSERVATION", external_id: observation.external_id,
          });
        }
        acknowledgements.push({ operation: "upsert", external_id: observation.external_id, status: "identical" });
        continue;
      }
      await run(db, `
        INSERT INTO health_observations (
          user_id, provider, external_id, metric, start_at, end_at, timezone,
          value, unit, category, source_name, source_bundle_identifier, source_version, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        userId, provider, observation.external_id, observation.metric,
        observation.start_at, observation.end_at, observation.timezone,
        observation.value, observation.unit, observation.category,
        observation.source.name, observation.source.bundle, observation.source.version, importedAt,
      ]);
      acknowledgements.push({ operation: "upsert", external_id: observation.external_id, status: "upserted" });
    }
    await run(db, `
      UPDATE health_provider_states
      SET latest_successful_import = ?, updated_at = datetime('now')
      WHERE user_id = ? AND provider = ?
    `, [importedAt, userId, provider]);
    return {
      schema_version: "1.0",
      provider,
      sync_epoch: state.syncEpoch,
      acknowledgements,
    };
  });
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function observations(db, userId, provider, query) {
  const where = ["user_id = ?", "provider = ?"];
  const params = [userId, provider];
  const order = query.order === undefined ? "asc" : query.order;
  if (order !== "asc" && order !== "desc") {
    throw Object.assign(new Error("Invalid order"), { status: 400 });
  }
  if (query.from !== undefined) {
    if (!validDate(query.from)) throw Object.assign(new Error("Invalid from date"), { status: 400 });
    where.push("substr(start_at, 1, 10) >= ?");
    params.push(query.from);
  }
  if (query.to !== undefined) {
    if (!validDate(query.to)) throw Object.assign(new Error("Invalid to date"), { status: 400 });
    where.push("substr(start_at, 1, 10) <= ?");
    params.push(query.to);
  }
  if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
    throw Object.assign(new Error("from must not follow to"), { status: 400 });
  }
  if (query.metric !== undefined) {
    if (typeof query.metric !== "string" ||
        (!Object.hasOwn(SUPPORTED_METRICS, query.metric) && query.metric !== "sleep_analysis")) {
      throw Object.assign(new Error("Unsupported metric"), { status: 400 });
    }
    where.push("metric = ?");
    params.push(query.metric);
  }
  let limit = 30;
  if (query.limit !== undefined) {
    if (!/^[1-9]\d*$/.test(String(query.limit)) || Number(query.limit) > 100) {
      throw Object.assign(new Error("Invalid limit"), { status: 400 });
    }
    limit = Number(query.limit);
  }
  let cursor = 0;
  if (query.cursor !== undefined) {
    if (!/^[1-9]\d*$/.test(String(query.cursor))) {
      throw Object.assign(new Error("Invalid cursor"), { status: 400 });
    }
    cursor = Number(query.cursor);
  }
  if (cursor) {
    where.push(order === "desc" ? "id < ?" : "id > ?");
    params.push(cursor);
  }
  const rows = await all(db, `
    SELECT id, external_id, metric, start_at, end_at, timezone, value, unit, category,
      source_name, source_bundle_identifier, source_version, imported_at
    FROM health_observations
    WHERE ${where.join(" AND ")}
    ORDER BY id ${order === "desc" ? "DESC" : "ASC"}
    LIMIT ?
  `, [...params, limit + 1]);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map((row) => ({
    external_id: row.external_id,
    metric: row.metric,
    start_at: row.start_at,
    end_at: row.end_at,
    timezone: row.timezone,
    ...(row.value !== null ? { value: row.value, unit: row.unit } : {}),
    ...(row.category !== null ? { category: row.category } : {}),
    source: {
      name: row.source_name,
      bundle_identifier: row.source_bundle_identifier,
      ...(row.source_version !== null ? { version: row.source_version } : {}),
    },
    imported_at: row.imported_at,
  }));
  return {
    schema_version: "1.0",
    provider,
    items,
    next_cursor: hasMore ? String(rows[limit - 1].id) : null,
    pagination: { limit, has_more: hasMore },
  };
}

async function deleteProvider(db, userId, provider, body) {
  if (!body || typeof body !== "object" || body.confirmed !== true) {
    throw Object.assign(new Error("confirmed must be true"), { status: 400, code: "CONFIRMATION_REQUIRED" });
  }
  const state = await ensureProviderState(db, userId, provider);
  if (typeof body.expected_sync_epoch !== "string" || body.expected_sync_epoch !== state.syncEpoch) {
    throw Object.assign(new Error("Synchronization epoch is outdated"), { status: 409, code: "SYNC_EPOCH_OUTDATED" });
  }
  return withImmediateTransaction(db, async () => {
    const authoritative = await get(db, `
      SELECT sync_epoch AS syncEpoch FROM health_provider_states
      WHERE user_id = ? AND provider = ?
    `, [userId, provider]);
    if (!authoritative || body.expected_sync_epoch !== authoritative.syncEpoch) {
      throw Object.assign(new Error("Synchronization epoch is outdated"), { status: 409, code: "SYNC_EPOCH_OUTDATED" });
    }
    const existing = await all(db, `
      SELECT external_id FROM health_observations
      WHERE user_id = ? AND provider = ?
    `, [userId, provider]);
    await run(db, "DELETE FROM health_observations WHERE user_id = ? AND provider = ?", [userId, provider]);
    for (const row of existing) {
      await run(db, `
        INSERT INTO health_observation_tombstones (user_id, provider, external_id, reason, deleted_at)
        VALUES (?, ?, ?, 'provider_delete', datetime('now'))
        ON CONFLICT(user_id, provider, external_id) DO UPDATE SET deleted_at = deleted_at
      `, [userId, provider, row.external_id]);
    }
    const epoch = crypto.randomUUID();
    await run(db, `
      UPDATE health_provider_states
      SET upload_enabled = 0, sync_epoch = ?, latest_successful_import = NULL,
        updated_at = datetime('now')
      WHERE user_id = ? AND provider = ?
    `, [epoch, userId, provider]);
    return {
      schema_version: "1.0",
      provider,
      deleted: true,
      upload_enabled: false,
      sync_epoch: epoch,
      deleted_observation_count: existing.length,
      retention: "Provider observations and synchronized provider data are deleted. Provider-delete tombstones invalidate pending retries until explicit re-enablement.",
    };
  });
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function isoTimeParts(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function zonedBoundary(date, hour, timezone) {
  const [year, month, day] = date.split("-").map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, 0, 0);
  let candidate = desired;
  for (let i = 0; i < 4; i++) {
    const parts = isoTimeParts(new Date(candidate), timezone);
    const represented = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour), Number(parts.minute), Number(parts.second),
    );
    const adjustment = desired - represented;
    candidate += adjustment;
  }
  return candidate;
}

function addDate(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().split("T")[0];
}

function unionDuration(intervals) {
  const clipped = intervals.filter((interval) => interval.end > interval.start)
    .sort((a, b) => a.start - b.start);
  if (!clipped.length) return null;
  let start = clipped[0].start;
  let end = clipped[0].end;
  let milliseconds = 0;
  for (const interval of clipped.slice(1)) {
    if (interval.start <= end) {
      end = Math.max(end, interval.end);
    } else {
      milliseconds += end - start;
      start = interval.start;
      end = interval.end;
    }
  }
  milliseconds += end - start;
  return milliseconds / 3600000;
}

function sourceInfo(rows) {
  const sources = [...new Map(rows.map((row) => [
    `${row.source_name}\u0000${row.source_bundle_identifier}\u0000${row.source_version ?? ""}`,
    {
      name: row.source_name,
      bundle_identifier: row.source_bundle_identifier,
      ...(row.source_version ? { version: row.source_version } : {}),
    },
  ])).values()].sort((a, b) => `${a.name}\u0000${a.bundle_identifier}`.localeCompare(`${b.name}\u0000${b.bundle_identifier}`));
  return sources;
}

async function dailySummary(db, userId, provider, query, now = new Date()) {
  if (!validDate(query.from) || !validDate(query.to) || query.from > query.to) {
    throw Object.assign(new Error("Invalid date range"), { status: 400 });
  }
  const fromTime = Date.parse(`${query.from}T00:00:00.000Z`);
  const toTime = Date.parse(`${query.to}T00:00:00.000Z`);
  if ((toTime - fromTime) / 86400000 >= 366) {
    throw Object.assign(new Error("Date range must not exceed 366 days"), { status: 400 });
  }
  const timezone = typeof query.timezone === "string" ? query.timezone : null;
  if (!validTimezone(timezone) || timezone === null) {
    throw Object.assign(new Error("timezone must be a valid IANA timezone"), { status: 400 });
  }
  const rows = await all(db, `
    SELECT id, metric, start_at, end_at, timezone, value, unit, category,
      source_name, source_bundle_identifier, source_version
    FROM health_observations
    WHERE user_id = ? AND provider = ?
      AND julianday(start_at) <= ?
      AND julianday(end_at) >= ?
    ORDER BY end_at ASC, id ASC
  `, [userId, provider, (toTime + 2 * 86400000) / 86400000 + 2440587.5,
    (fromTime - 2 * 86400000) / 86400000 + 2440587.5]);

  const items = [];
  for (let date = query.from; date <= query.to; date = addDate(date, 1)) {
    const next = addDate(date, 1);
    const hrv = rows.filter((row) => row.metric === "hrv_sdnn" && isoTimeParts(new Date(row.start_at), timezone).year &&
      isoTimeParts(new Date(row.start_at), timezone).month &&
      `${isoTimeParts(new Date(row.start_at), timezone).year}-${isoTimeParts(new Date(row.start_at), timezone).month}-${isoTimeParts(new Date(row.start_at), timezone).day}` === date);
    const resting = rows.filter((row) => row.metric === "resting_heart_rate").filter((row) => {
      const p = isoTimeParts(new Date(row.end_at), timezone);
      return `${p.year}-${p.month}-${p.day}` === date;
    }).sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at) ||
      a.source_bundle_identifier.localeCompare(b.source_bundle_identifier) || a.external_id?.localeCompare(b.external_id) || a.id - b.id);
    const respiratory = rows.filter((row) => row.metric === "respiratory_rate").filter((row) => {
      const p = isoTimeParts(new Date(row.start_at), timezone);
      return `${p.year}-${p.month}-${p.day}` === date;
    });
    const body = rows.filter((row) => row.metric === "body_mass").filter((row) => {
      const p = isoTimeParts(new Date(row.end_at), timezone);
      return `${p.year}-${p.month}-${p.day}` === date;
    }).sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at) ||
      a.source_bundle_identifier.localeCompare(b.source_bundle_identifier) || a.id - b.id);

    function numeric(metric, values, aggregation, sourceRows, latestTimestamp = null) {
      if (!values.length) return null;
      const latest = latestTimestamp ?? sourceRows.reduce((current, row) =>
        Date.parse(row.end_at) > Date.parse(current) ? row.end_at : current, sourceRows[0].end_at);
      return {
        metric,
        value: aggregation === "median" ? median(values) : values.at(-1),
        unit: SUPPORTED_METRICS[metric],
        aggregation_method: aggregation,
        observation_count: sourceRows.length,
        sources: sourceInfo(sourceRows),
        coverage: "complete",
        latest_measurement_at: latest,
        missing: false,
        stale: now.valueOf() - Date.parse(latest) > 36 * 3600000,
      };
    }

    const hrvValues = hrv.map((row) => row.value);
    const hrvMeasurement = numeric("hrv_sdnn", hrvValues, "median", hrv);
    const restingRows = resting.slice(0, 1);
    const restingValue = restingRows[0]?.value ?? null;
    const restingMeasurement = restingValue === null ? null : numeric(
      "resting_heart_rate", [restingValue], "latest", restingRows, restingRows[0].end_at);
    const respiratoryValues = respiratory.map((row) => row.value);
    const respiratoryMeasurement = numeric("respiratory_rate", respiratoryValues, "median", respiratory);
    const bodyRows = body.slice(0, 1);
    const bodyValue = bodyRows[0]?.value ?? null;
    const bodyMeasurement = bodyValue === null ? null : numeric(
      "body_mass", [bodyValue], "latest", bodyRows, bodyRows[0].end_at);

    const calendarStart = zonedBoundary(date, 0, timezone);
    const calendarEnd = zonedBoundary(next, 0, timezone);
    const overnightStart = zonedBoundary(addDate(date, -1), 18, timezone);
    const overnightEnd = zonedBoundary(date, 12, timezone);
    function sleepMeasurement(windowStart, windowEnd, windowType) {
      const intervals = rows.filter((row) => row.metric === "sleep_analysis" &&
        ASLEEP_CATEGORIES.has(row.category)).map((row) => ({
          start: Math.max(Date.parse(row.start_at), windowStart),
          end: Math.min(Date.parse(row.end_at), windowEnd),
          row,
        })).filter((item) => item.end > item.start);
      const hours = unionDuration(intervals.map(({ start, end }) => ({ start, end })));
      if (hours === null) return null;
      const sourceRows = intervals.map((item) => item.row);
const latest = sourceRows.reduce((current, row) =>
        Date.parse(row.end_at) > Date.parse(current) ? row.end_at : current, sourceRows[0].end_at);
      const coverageIntervals = rows.filter((row) => row.metric === "sleep_analysis")
        .map((row) => ({
          start: Math.max(Date.parse(row.start_at), windowStart),
          end: Math.min(Date.parse(row.end_at), windowEnd),
        })).filter((item) => item.end > item.start);
      const observedHours = unionDuration(coverageIntervals);
      const windowCoverage = (windowEnd - windowStart) / 3600000;
      const coverage = observedHours !== null && observedHours >= windowCoverage * 0.9
        ? "complete" : "partial";
      return {
        metric: "sleep_analysis",
        value: hours,
        unit: "h",
        aggregation_method: "union_overlapping_asleep_intervals",
        observation_count: sourceRows.length,
        sources: sourceInfo(sourceRows),
        window_type: windowType,
        window_start: new Date(windowStart).toISOString(),
        window_end: new Date(windowEnd).toISOString(),
        coverage,
        latest_measurement_at: latest,
        missing: false,
        stale: now.valueOf() - Date.parse(latest) > 36 * 3600000,
      };
    }
    const sleepCalendar = sleepMeasurement(calendarStart, calendarEnd, "calendar_day");
    const sleepOvernight = sleepMeasurement(overnightStart, overnightEnd, "overnight");

    const measurements = [hrvMeasurement, restingMeasurement, respiratoryMeasurement, bodyMeasurement,
      sleepCalendar, sleepOvernight].filter(Boolean);
    const metrics = new Set(["hrv_sdnn", "resting_heart_rate", "respiratory_rate", "body_mass", "sleep_analysis"]);
    const missing = [...metrics].filter((metric) => !measurements.some((item) => item.metric === metric));
    items.push({
      date,
      timezone,
      measurements,
      missing,
      stale: measurements.filter((item) => item.stale).map((item) => item.metric),
    });
    if (date === query.to) break;
  }
  return { schema_version: "1.0", provider, timezone, items };
}

async function coachingSummary(db, userId, from, to, timezone) {
  await initialize(db);
  const states = await all(db, `
    SELECT provider FROM health_provider_states
    WHERE user_id = ? AND coaching_share_enabled = 1
  `, [userId]);
  if (!states.length) return null;
  const summaries = [];
  for (const state of states) {
    const summary = await dailySummary(db, userId, state.provider,
      { from, to, timezone }, new Date());
    summaries.push({ provider: state.provider, timezone, items: summary.items });
  }
  return {
    sharing_enabled: true,
    providers: summaries,
  };
}

module.exports = {
  SUPPORTED_METRICS,
  SLEEP_CATEGORIES,
  initialize,
  status,
  consent,
  batch,
  observations,
  deleteProvider,
  dailySummary,
  coachingSummary,
  validateObservation,
  validProvider,
};

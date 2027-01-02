const crypto = require("node:crypto");
const { transaction } = require("./dailyPlanStore");

const LEGACY_METRICS = Object.freeze({
  hrv_sdnn: "ms",
  resting_heart_rate: "bpm",
  respiratory_rate: "breaths/min",
  body_mass: "kg",
});
const SUPPORTED_METRICS = Object.freeze({
  ...LEGACY_METRICS,
  heart_rate: "bpm",
  sleeping_wrist_temperature: "degC",
  oxygen_saturation: "%",
  step_count: "count",
  active_energy_burned: "kcal",
  basal_energy_burned: "kcal",
  walking_running_distance: "m",
  flights_climbed: "count",
  body_fat_percentage: "%",
  heart_rate_recovery_one_minute: "bpm",
  workout_effort_score: "apple_effort_score",
  estimated_workout_effort_score: "apple_effort_score",
});
const legacyMetric = (metric) => metric === "sleep_analysis" || Object.hasOwn(LEGACY_METRICS, metric);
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
    CREATE TABLE IF NOT EXISTS health_user_preferences (
      user_id TEXT PRIMARY KEY,
      sleep_goal_minutes INTEGER
    );
  `, (error) => error ? reject(error) : resolve()));
  return true;
}

async function preferences(db, userId, body) {
  if (body !== undefined) {
    if (!body || Object.keys(body).some((key) => key !== "sleep_goal_minutes") ||
        !Object.hasOwn(body, "sleep_goal_minutes") ||
        (body.sleep_goal_minutes !== null &&
          (!Number.isInteger(body.sleep_goal_minutes) || body.sleep_goal_minutes < 1 || body.sleep_goal_minutes > 1440))) {
      throw Object.assign(new Error("Invalid individual sleep goal"), { status: 400 });
    }
    await run(db, `INSERT INTO health_user_preferences (user_id, sleep_goal_minutes) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET sleep_goal_minutes = excluded.sleep_goal_minutes`,
    [userId, body.sleep_goal_minutes]);
  }
  const row = await get(db, "SELECT sleep_goal_minutes FROM health_user_preferences WHERE user_id = ?", [userId]);
  if (row?.sleep_goal_minutes != null &&
      (!Number.isInteger(row.sleep_goal_minutes) || row.sleep_goal_minutes < 1 || row.sleep_goal_minutes > 1440)) {
    throw new Error("Invalid stored health preferences");
  }
  return { sleep_goal_minutes: row?.sleep_goal_minutes ?? null };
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
  if (typeof observation.value !== "number" || !Number.isFinite(observation.value) ||
      (observation.value < 0 && observation.metric !== "sleeping_wrist_temperature") ||
      (unit === "%" && observation.value > 100)) {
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
    supported_metrics: ["sleep_analysis", ...Object.keys(SUPPORTED_METRICS)],
    summary_capabilities: ["recovery", "sleep_stages", "activity", "baselines", "sleep_goal"],
    observation_coverage: coverage.filter((row) => legacyMetric(row.metric)).map((row) => ({
      metric: row.metric,
      count: row.count,
      latest_at: row.latestAt,
    })),
    extended_observation_coverage: coverage.filter((row) => !legacyMetric(row.metric)).map((row) => ({
      metric: row.metric, count: row.count, latest_at: row.latestAt,
    })),
  };
  latestByMetric[field] = kept.reduce((latest, row) =>
    latest === null || Date.parse(row.end_at) > Date.parse(latest) ? row.end_at : latest, null);
}

async function consent(db, userId, provider, { upload_enabled, coaching_share_enabled }) {
  return transaction(db, async (conn) => {
    await ensureProviderState(conn, userId, provider);
    await run(conn, `
      UPDATE health_provider_states
      SET upload_enabled = COALESCE(?, upload_enabled),
        coaching_share_enabled = COALESCE(?, coaching_share_enabled),
        sync_epoch = ?, updated_at = datetime('now')
      WHERE user_id = ? AND provider = ?
    `, [upload_enabled === undefined ? null : Number(upload_enabled),
      coaching_share_enabled === undefined ? null : Number(coaching_share_enabled),
      crypto.randomUUID(), userId, provider]);
    await run(conn, `
      DELETE FROM health_observation_tombstones
      WHERE user_id = ? AND provider = ? AND reason = 'provider_delete'
        AND EXISTS (SELECT 1 FROM health_provider_states
          WHERE user_id = ? AND provider = ? AND upload_enabled = 1)
    `, [userId, provider, userId, provider]);
    return status(conn, userId, provider);
  });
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

  return transaction(db, async (db) => {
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
  } else if (query.include_extended !== "true") {
    const legacy = ["sleep_analysis", ...Object.keys(LEGACY_METRICS)];
    where.push(`metric IN (${legacy.map(() => "?").join(",")})`);
    params.push(...legacy);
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
  return transaction(db, async (db) => {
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

const timeFormatters = new Map();
function isoTimeParts(date, timezone) {
  if (!timeFormatters.has(timezone)) {
    if (timeFormatters.size >= 64) timeFormatters.delete(timeFormatters.keys().next().value);
    timeFormatters.set(timezone, new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }));
  }
  const parts = timeFormatters.get(timezone).formatToParts(date);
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

function extendedDay(rows, date, timezone) {
  const start = zonedBoundary(addDate(date, -1), 18, timezone);
  const end = zonedBoundary(date, 12, timezone);
  const clips = rows.filter((row) => row.metric === "sleep_analysis").map((row) => ({
    start: Math.max(Date.parse(row.start_at), start),
    end: Math.min(Date.parse(row.end_at), end), row,
  })).filter((interval) => interval.end > interval.start);
  const asleep = clips.filter(({ row }) => ASLEEP_CATEGORIES.has(row.category));
  const minutes = (intervals) => {
    const hours = unionDuration(intervals);
    return hours === null ? null : hours * 60;
  };
  const total = minutes(asleep);
  const first = asleep.length ? Math.min(...asleep.map((item) => item.start)) : null;
  const last = asleep.length ? Math.max(...asleep.map((item) => item.end)) : null;
  const stages = Object.fromEntries([...ASLEEP_CATEGORIES].map((category) => [category, null]));
  const points = [...new Set(asleep.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  let conflicts = 0;
  for (let index = 1; index < points.length; index++) {
    const categories = new Set(asleep.filter((interval) =>
      interval.start < points[index] && interval.end > points[index - 1])
      .map(({ row }) => row.category));
    const specific = [...categories].filter((category) => category !== "asleep_unspecified");
    const category = specific.length === 1 ? specific[0]
      : specific.length === 0 && categories.size ? "asleep_unspecified" : null;
    const duration = (points[index] - points[index - 1]) / 60000;
    if (category) stages[category] = (stages[category] ?? 0) + duration;
    else if (specific.length > 1) conflicts += duration;
  }
  const awake = clips.filter(({ row }) => row.category === "awake" && first !== null)
    .map((interval) => ({ start: Math.max(interval.start, first), end: Math.min(interval.end, last) }))
    .filter((interval) => interval.end > interval.start);
  const awakePoints = [...new Set([...awake, ...asleep].flatMap(({ start, end }) => [start, end]))]
    .sort((a, b) => a - b);
  const awakeOnly = [];
  for (let index = 1; index < awakePoints.length; index++) {
    const a = awakePoints[index - 1], b = awakePoints[index];
    if (awake.some((item) => item.start < b && item.end > a) &&
        !asleep.some((item) => item.start < b && item.end > a)) {
      const previous = awakeOnly.at(-1);
      if (previous?.end === a) previous.end = b;
      else awakeOnly.push({ start: a, end: b });
    }
  }
  const opportunity = minutes(clips.filter(({ row }) => row.category === "in_bed"));
  const recovery = {};
  const sampleCounts = {};
  const latestByMetric = {};
  const sourcesByMetric = {};
  let latest = null;
  for (const [metric, field, count] of [
    ["heart_rate", "sleeping_heart_rate_median_bpm", "sleeping_heart_rate_sample_count"],
    ["hrv_sdnn", "sleeping_hrv_sdnn_median_ms", "sleeping_hrv_sample_count"],
    ["respiratory_rate", "sleeping_respiratory_rate_median", "sleeping_respiratory_rate_sample_count"],
    ["oxygen_saturation", "sleeping_spo2_median_percent", "sleeping_spo2_sample_count"],
    ["sleeping_wrist_temperature", "sleeping_wrist_temperature_c", "sleeping_wrist_temperature_sample_count"],
  ]) {
    const selected = rows.filter((row) => {
      if (row.metric !== metric) return false;
      const sampleStart = Date.parse(row.start_at), sampleEnd = Date.parse(row.end_at);
      return asleep.some((interval) => sampleStart === sampleEnd
        ? sampleStart >= interval.start && sampleStart < interval.end
        : sampleStart < interval.end && sampleEnd > interval.start);
    });
    const unique = [...new Map(selected.map((row) => [
      `${Date.parse(row.start_at)}\0${Date.parse(row.end_at)}\0${row.value}`, row,
    ])).values()];
    recovery[field] = median(unique.map((row) => row.value));
    recovery[count] = unique.length;
    sampleCounts[field] = unique.length;
    sourcesByMetric[field] = sourceInfo(selected);
    latestByMetric[field] = unique.reduce((value, row) =>
      value === null || Date.parse(row.end_at) > Date.parse(value) ? row.end_at : value, null);
    for (const row of unique) if (latest === null || Date.parse(row.end_at) > Date.parse(latest)) latest = row.end_at;
    if (metric === "heart_rate") {
      const values = unique.map((row) => row.value).sort((a, b) => a - b);
      const position = (values.length - 1) * 0.1;
      recovery.sleeping_heart_rate_p10_bpm = values.length
        ? values[Math.floor(position)] + (values[Math.ceil(position)] - values[Math.floor(position)]) *
          (position - Math.floor(position)) : null;
      sourcesByMetric.sleeping_heart_rate_p10_bpm = sourcesByMetric[field];
      latestByMetric.sleeping_heart_rate_p10_bpm = latestByMetric[field];
    }
  }
  const dayStart = zonedBoundary(date, 0, timezone);
  const dayEnd = zonedBoundary(addDate(date, 1), 0, timezone);
  const activity = {};
  for (const [metric, field] of [
    ["step_count", "steps_total"], ["active_energy_burned", "active_energy_kcal"],
    ["basal_energy_burned", "basal_energy_kcal"], ["walking_running_distance", "walking_running_distance_m"],
    ["flights_climbed", "flights_climbed"],
  ]) {
    const candidates = rows.filter((row) => row.metric === metric &&
      Date.parse(row.start_at) >= dayStart && Date.parse(row.start_at) < dayEnd &&
      Date.parse(row.end_at) <= dayEnd);
    const groups = new Map();
    for (const row of candidates) {
      const key = `${row.source_bundle_identifier}\0${row.source_name}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const sources = [...groups.entries()].map(([key, samples]) => ({
      key, samples, coverage: unionDuration(samples.map((row) =>
        ({ start: Date.parse(row.start_at), end: Date.parse(row.end_at) }))) ?? 0,
    })).sort((a, b) => b.coverage - a.coverage || a.key.localeCompare(b.key));
    const chosen = sources[0];
    const kept = [];
    for (const row of (chosen?.samples ?? []).sort((a, b) =>
      Date.parse(a.start_at) - Date.parse(b.start_at) ||
      Date.parse(b.end_at) - Date.parse(a.end_at) || a.id - b.id)) {
      if (!kept.some((other) => Date.parse(row.start_at) < Date.parse(other.end_at) &&
          Date.parse(row.end_at) > Date.parse(other.start_at) ||
          Date.parse(row.start_at) === Date.parse(other.start_at) &&
          Date.parse(row.end_at) === Date.parse(other.end_at))) kept.push(row);
    }
    const coverage = (unionDuration(kept.map((row) =>
      ({ start: Date.parse(row.start_at), end: Date.parse(row.end_at) }))) ?? 0) * 3600000 / (dayEnd - dayStart);
    const observed = kept.length ? kept.reduce((sum, row) => sum + row.value, 0) : null;
    activity[field] = {
      value: coverage >= 1 ? observed : null, observed_value: observed,
      unit: SUPPORTED_METRICS[metric], coverage: coverage >= 1 ? "complete" : kept.length ? "partial" : "missing",
      captured_interval_fraction: coverage, sample_count: kept.length,
      excluded_sample_count: candidates.length - kept.length, sources: sourceInfo(kept),
      aggregation_method: "single_source_non_overlapping_intervals",
    };
    sourcesByMetric[field] = activity[field].sources;
    latestByMetric[field] = kept.reduce((value, row) =>
      value === null || Date.parse(row.end_at) > Date.parse(value) ? row.end_at : value, null);
    for (const row of kept) if (latest === null || Date.parse(row.end_at) > Date.parse(latest)) latest = row.end_at;
  }
  const body = {};
  for (const [metric, field] of [["body_mass", "body_mass_kg"], ["body_fat_percentage", "body_fat_percent"],
    ["resting_heart_rate", "resting_heart_rate_bpm"], ["heart_rate_recovery_one_minute", "heart_rate_recovery_one_minute_bpm"]]) {
    const samples = rows.filter((row) => row.metric === metric &&
      Date.parse(row.end_at) >= dayStart && Date.parse(row.end_at) < dayEnd)
      .sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at) ||
        a.source_bundle_identifier.localeCompare(b.source_bundle_identifier) || a.id - b.id);
    body[field] = samples[0]?.value ?? null;
    sampleCounts[field] = samples.length;
    latestByMetric[field] = samples[0]?.end_at ?? null;
    sourcesByMetric[field] = sourceInfo(samples.slice(0, 1));
  }
  for (const row of rows.filter((row) => row.localEndDate === date)) {
    if (latest === null || Date.parse(row.end_at) > Date.parse(latest)) latest = row.end_at;
  }
  sampleCounts.total_sleep_minutes = asleep.length;
  latestByMetric.total_sleep_minutes = last === null ? null : new Date(last).toISOString();
  latestByMetric.sleep_midpoint_minutes = latestByMetric.total_sleep_minutes;
  sourcesByMetric.total_sleep_minutes = sourceInfo(asleep.map(({ row }) => row));
  sourcesByMetric.sleep_midpoint_minutes = sourcesByMetric.total_sleep_minutes;
  sampleCounts.sleeping_heart_rate_p10_bpm = sampleCounts.sleeping_heart_rate_median_bpm;
  return {
    date, recovery, activity, body_composition: body,
    sleep: {
      sleep_start_at: first === null ? null : new Date(first).toISOString(),
      sleep_end_at: last === null ? null : new Date(last).toISOString(),
      total_sleep_minutes: total, sleep_opportunity_minutes: opportunity,
      awake_after_sleep_onset_minutes: awake.length ? minutes(awakeOnly) ?? 0 : null,
      awakening_count: awake.length ? awakeOnly.filter((item) => item.end - item.start >= 60000).length : null,
      core_sleep_minutes: stages.asleep_core, deep_sleep_minutes: stages.asleep_deep,
      rem_sleep_minutes: stages.asleep_rem, unspecified_sleep_minutes: stages.asleep_unspecified,
      conflicting_stage_minutes: conflicts,
      sleep_efficiency_percent: opportunity !== null && total !== null && opportunity >= total
        ? total / opportunity * 100 : null,
      sleep_midpoint: first === null ? null : new Date((first + last) / 2).toISOString(),
      sleep_deficit_7d_minutes: null,
    },
    data_quality: { sample_counts: sampleCounts, latest_measurement_at: latest,
      latest_by_metric: latestByMetric, sources: sourcesByMetric,
      sample_confidence: Object.fromEntries(Object.entries(sampleCounts).map(([field, count]) =>
        [field, count === 0 ? "missing" : count < 3 ? "limited" : "recorded"])),
      sleep_stage_conflict: conflicts > 0, night_has_sleep_intervals: asleep.length > 0 },
  };
}

function personalBaselines(contexts, current, timezone) {
  const referenceMetrics = new Set([
    "sleeping_hrv_sdnn_median_ms", "sleeping_heart_rate_median_bpm", "resting_heart_rate_bpm",
    "sleeping_respiratory_rate_median", "sleeping_wrist_temperature_c", "total_sleep_minutes",
    "sleep_midpoint_minutes", "steps_total", "body_mass_kg",
  ]);
  const values = (context) => {
    const midpoint = context.sleep.sleep_midpoint && isoTimeParts(new Date(context.sleep.sleep_midpoint), timezone);
    const clock = midpoint ? Number(midpoint.hour) * 60 + Number(midpoint.minute) : null;
    return {
      ...context.recovery, ...context.body_composition,
      total_sleep_minutes: context.sleep.total_sleep_minutes,
      sleep_midpoint_minutes: clock === null ? null : clock >= 720 ? clock - 1440 : clock,
      steps_total: context.activity.steps_total.value,
    };
  };
  const result = {};
  for (const [metric, value] of Object.entries(values(current))) {
    if (!referenceMetrics.has(metric)) continue;
    result[metric] = [7, 14, 28].map((days) => {
      const history = contexts.filter((item) => item.date < current.date &&
        item.date >= addDate(current.date, -days) && Number.isFinite(values(item)[metric]));
      const samples = history.map((item) => values(item)[metric]);
      const minimum = Math.max(4, Math.ceil(days / 2));
      const reference = samples.length >= minimum ? median(samples) : null;
      const mad = reference === null ? null : median(samples.map((sample) => Math.abs(sample - reference)));
      const deviation = reference === null || value === null ? null : value - reference;
      const previous = samples.slice(0, -Math.min(3, samples.length));
      const recent = samples.slice(-3);
      const trend = previous.length >= 3 && recent.length >= 3 && reference !== null
        ? median(recent) - median(previous) : null;
      return {
        current_value: value, baseline_value: reference, deviation_absolute: deviation,
        deviation_percent: deviation === null || reference === 0 || metric.includes("temperature") || metric === "sleep_midpoint_minutes"
          ? null : deviation / Math.abs(reference) * 100,
        median_absolute_deviation: mad, trend: trend === null ? "insufficient_data"
          : Math.abs(trend) <= (mad ?? 0) * 0.1 ? "stable" : trend > 0 ? "rising" : "falling",
        baseline_window_days: days, valid_days: samples.length, sample_count: history.reduce((sum, item) =>
          sum + (item.data_quality.sample_counts[metric] ??
            (metric === "sleep_midpoint_minutes" ? item.data_quality.sample_counts.total_sleep_minutes
              : metric === "steps_total" ? item.activity.steps_total.sample_count : 0)), 0),
        coverage: samples.length / days, confidence: reference === null ? "building"
          : samples.length === days ? "supported" : "limited",
        latest_measurement_at: current.data_quality.latest_by_metric[metric] ?? null,
      };
    });
  }
  return result;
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
    (fromTime - 30 * 86400000) / 86400000 + 2440587.5]);
  for (const row of rows) {
    for (const [field, timestamp] of [["localStartDate", row.start_at], ["localEndDate", row.end_at]]) {
      const parts = isoTimeParts(new Date(timestamp), timezone);
      row[field] = `${parts.year}-${parts.month}-${parts.day}`;
    }
  }

  const items = [];
  const contexts = [];
  for (let date = addDate(query.from, -28); date <= query.to; date = addDate(date, 1)) {
    const next = addDate(date, 1);
    const hrv = rows.filter((row) => row.metric === "hrv_sdnn" && row.localStartDate === date);
    const resting = rows.filter((row) => row.metric === "resting_heart_rate" && row.localEndDate === date)
      .sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at) ||
      a.source_bundle_identifier.localeCompare(b.source_bundle_identifier) || a.external_id?.localeCompare(b.external_id) || a.id - b.id);
    const respiratory = rows.filter((row) => row.metric === "respiratory_rate" && row.localStartDate === date);
    const body = rows.filter((row) => row.metric === "body_mass" && row.localEndDate === date)
      .sort((a, b) => Date.parse(b.end_at) - Date.parse(a.end_at) ||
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
    contexts.push(extendedDay(rows, date, timezone));
    if (date === query.to) break;
  }
  const current = contexts.at(-1);
  current.data_quality.stale = current.data_quality.latest_measurement_at === null ||
    now.valueOf() - Date.parse(current.data_quality.latest_measurement_at) > 36 * 3600000;
  const goal = (await preferences(db, userId)).sleep_goal_minutes;
  const baselines = personalBaselines(contexts, current, timezone);
  const recentSleep = contexts.filter((item) => item.date >= addDate(current.date, -6))
    .map((item) => item.sleep.total_sleep_minutes).filter(Number.isFinite);
  current.sleep.sleep_duration_7d_average = recentSleep.length >= 4
    ? recentSleep.reduce((sum, value) => sum + value, 0) / recentSleep.length : null;
  current.sleep.sleep_duration_7d_valid_nights = recentSleep.length;
  current.sleep.sleep_goal_minutes = goal;
  current.sleep.sleep_deficit_7d_minutes = goal !== null && recentSleep.length === 7
    ? Math.max(0, goal * 7 - recentSleep.reduce((sum, value) => sum + value, 0)) : null;
  const temperature = baselines.sleeping_wrist_temperature_c.find((item) => item.baseline_window_days === 28);
  current.recovery.sleeping_wrist_temperature_deviation_c = temperature.deviation_absolute;
  return {
    schema_version: "1.0", provider, timezone, items: items.filter((item) => item.date >= query.from),
    recovery: current.recovery, sleep: current.sleep, activity: current.activity,
    body_composition: current.body_composition, baselines, data_quality: current.data_quality,
    trends: contexts.filter((item) => item.date >= addDate(current.date, -27)).map((item) => ({
      date: item.date, recovery: item.recovery, total_sleep_minutes: item.sleep.total_sleep_minutes,
      body_mass_kg: item.body_composition.body_mass_kg, steps_total: item.activity.steps_total.value,
    })),
  };
}

async function coachingSummary(db, userId, from, to, timezone) {
  const states = await all(db, `
    SELECT provider FROM health_provider_states
    WHERE user_id = ? AND coaching_share_enabled = 1
  `, [userId]);
  if (!states.length) return null;
  const summaries = [];
  for (const state of states) {
    const summary = await dailySummary(db, userId, state.provider,
      { from, to, timezone }, new Date());
    const { schema_version: _version, ...derived } = summary;
    summaries.push(derived);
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
  preferences,
  batch,
  observations,
  deleteProvider,
  dailySummary,
  coachingSummary,
  validateObservation,
  validProvider,
};

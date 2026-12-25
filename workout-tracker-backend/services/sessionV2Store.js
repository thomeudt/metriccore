const { all, run, transaction, ensureDailyPlanRevisions } = require("./dailyPlanStore");
const { validateSessionDay } = require("../schemas/sessionV2");
const { catalog } = require("../catalog/validate");
const { isDeepStrictEqual } = require("node:util");
const { validDate } = require("./isoDate");
const { version: actualVersion } = require("./actuals");
const { actualRules, planRules, validateChanged } = require("./domainValidation");
const { assertLegacyDocument } = require("./sessionVersionGuard");
const { assertRetainedFields } = require("./retainedFields");
const { ensureActualRevisions } = require("./actualRevisions");

const definitions = new Map(catalog.exercises.map((exercise) => [exercise.id, exercise]));
const v2ActualRules = Object.fromEntries(Object.entries(actualRules).flatMap(([path, max]) =>
  path.startsWith("nutrition.") ? [[path, max]]
    : path.startsWith("body.") ? [[`observations.${path}`, max]]
      : !path.includes(".") ? [[`observations.${path}`, max]] : []));
const v2PlanRules = Object.fromEntries(Object.entries(planRules).filter(([path]) => path.startsWith("nutrition.")));

function canonicalJson(value) {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
      : item);
}

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function assertDayOpenFieldsPreserved(kind, previous, next) {
  if (!previous) return;
  const fields = kind === "plan" ? ["nutrition", "supplements"] : ["observations", "nutrition", "supplements"];
  for (const field of fields) {
    if (Object.hasOwn(previous, field) && !Object.hasOwn(next, field)) {
      throw failure(409, "Existing open fields must be included; use null to clear a field explicitly.");
    }
    assertRetainedFields(previous[field], next[field]);
  }
  if (kind === "actual") {
    const sessions = new Map(previous.sessions.map((session) => [session.session_id, session]));
    for (const session of next.sessions) {
      const old = sessions.get(session.session_id);
      if (old && Object.hasOwn(old, "measured") && !Object.hasOwn(session, "measured")) {
        throw failure(409, "Existing open fields must be included; use null to clear a field explicitly.");
      }
      assertRetainedFields(old?.measured, session.measured);
    }
  }
}

function initialize(db) {
  return transaction(db, async (conn) => {
    const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
    if (!tables.has("daily_plans") || !tables.has("actuals")) {
      throw new Error("Legacy plan and actuals tables must be initialized before session v2.");
    }
    await ensureDailyPlanRevisions(conn);
    await ensureActualRevisions(conn);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_days (
      user_id TEXT NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL,
      revision INTEGER NOT NULL, PRIMARY KEY (user_id, kind, date)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_revision_counter (
      id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL
    )`);
    await run(conn, `INSERT OR IGNORE INTO session_v2_revision_counter (id, value)
      SELECT 1, COALESCE(MAX(revision), 0) FROM session_v2_days`);
    await run(conn, `UPDATE session_v2_revision_counter SET value = MAX(value,
      (SELECT COALESCE(MAX(revision), 0) FROM session_v2_days)) WHERE id = 1`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_planned_ids (
      user_id TEXT NOT NULL, session_id TEXT NOT NULL, date TEXT NOT NULL,
      PRIMARY KEY (user_id, session_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_actual_links (
      user_id TEXT NOT NULL, date TEXT NOT NULL, session_id TEXT NOT NULL, planned_session_id TEXT NOT NULL,
      PRIMARY KEY (user_id, date, session_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_actual_ids (
      user_id TEXT NOT NULL, session_id TEXT NOT NULL, date TEXT NOT NULL,
      PRIMARY KEY (user_id, session_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_actual_set_ids (
      user_id TEXT NOT NULL, set_id TEXT NOT NULL, date TEXT NOT NULL, session_id TEXT NOT NULL,
      PRIMARY KEY (user_id, set_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_provider_refs (
      user_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL, external_id TEXT NOT NULL,
      date TEXT NOT NULL, session_id TEXT NOT NULL,
      PRIMARY KEY (user_id, provider, account_id, external_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_imports (
      user_id TEXT NOT NULL, provider TEXT NOT NULL, account_id TEXT NOT NULL, external_id TEXT NOT NULL,
      date TEXT NOT NULL, session_id TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (user_id, provider, account_id, external_id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_legacy_write_gate (
      id INTEGER PRIMARY KEY CHECK(id = 1), blocked INTEGER NOT NULL CHECK(blocked IN (0, 1))
    )`);
    await run(conn, "INSERT OR IGNORE INTO session_v2_legacy_write_gate (id, blocked) VALUES (1, 0)");
    const collisions = await all(conn, `SELECT 1 FROM session_v2_days AS v
      WHERE (v.kind = 'plan' AND EXISTS (
        SELECT 1 FROM daily_plans AS legacy WHERE legacy.user_id = v.user_id AND legacy.date = v.date))
      OR (v.kind = 'actual' AND EXISTS (
        SELECT 1 FROM actuals AS legacy WHERE legacy.user_id = v.user_id AND legacy.date = v.date))
      LIMIT 1`);
    if (collisions.length) throw new Error("Session v2 and legacy data overlap; resolve the conflict before startup.");

    for (const [table, kind] of [["daily_plans", "plan"], ["actuals", "actual"]]) {
      for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
        await run(conn, `CREATE TRIGGER IF NOT EXISTS session_v2_rollback_${table}_${operation.toLowerCase()}
          BEFORE ${operation} ON ${table}
          WHEN NOT EXISTS (SELECT 1 FROM session_v2_legacy_write_gate WHERE id = 1 AND blocked = 0)
          BEGIN SELECT RAISE(ABORT, 'SESSION_V2_LEGACY_WRITES_BLOCKED'); END`);
        const checks = operation === "INSERT" ? ["NEW"] : operation === "DELETE" ? ["OLD"] : ["OLD", "NEW"];
        const condition = checks.map((row) => `EXISTS (
          SELECT 1 FROM session_v2_days WHERE user_id = ${row}.user_id AND date = ${row}.date AND kind = '${kind}'
        )`).join(" OR ");
        await run(conn, `CREATE TRIGGER IF NOT EXISTS session_v2_guard_${table}_${operation.toLowerCase()}
          BEFORE ${operation} ON ${table} WHEN ${condition}
          BEGIN SELECT RAISE(ABORT, 'SESSION_V2_UPGRADE_REQUIRED'); END`);
      }
    }
    for (const operation of ["INSERT", "UPDATE"]) {
      await run(conn, `CREATE TRIGGER IF NOT EXISTS session_v2_guard_days_${operation.toLowerCase()}
        BEFORE ${operation} ON session_v2_days
        WHEN (NEW.kind = 'plan' AND EXISTS (
          SELECT 1 FROM daily_plans WHERE user_id = NEW.user_id AND date = NEW.date))
        OR (NEW.kind = 'actual' AND EXISTS (
          SELECT 1 FROM actuals WHERE user_id = NEW.user_id AND date = NEW.date))
        BEGIN SELECT RAISE(ABORT, 'SESSION_V2_LEGACY_CONFLICT'); END`);
    }
  });
}

async function get(db, userId, kind, date) {
  const [row] = await all(db, "SELECT data, revision FROM session_v2_days WHERE user_id = ? AND kind = ? AND date = ?",
    [userId, kind, date]);
  return row ? { day: JSON.parse(row.data), revision: row.revision } : { day: null, revision: 0 };
}

function timelineQuery(userId, kind, from, to) {
  const legacyTable = kind === "plan" ? "daily_plans" : "actuals";
  const legacyId = kind === "plan" ? "NULL" : "id";
  const legacyRevision = kind === "plan" ? "revision" : "mutation_revision";
  const range = `${from ? " AND date >= ?" : ""}${to ? " AND date <= ?" : ""}`;
  const dateParams = [...(from ? [from] : []), ...(to ? [to] : [])];
  const query = `WITH entries AS (
    SELECT date, data, ${legacyRevision} AS revision, ${legacyId} AS legacy_id, 'legacy' AS source
    FROM ${legacyTable} WHERE user_id = ?${range}
    UNION ALL
    SELECT date, data, revision, NULL AS legacy_id, 'v2' AS source
    FROM session_v2_days WHERE user_id = ? AND kind = ?${range}
  )`;
  return { query, params: [userId, ...dateParams, userId, kind, ...dateParams] };
}

function timelineItem(kind, row) {
  const data = JSON.parse(row.data);
  if (row.source === "legacy") assertLegacyDocument(data);
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      (data.date !== undefined && data.date !== row.date) ||
      (row.source === "v2" && !validateSessionDay(kind, data))) {
    throw new Error("Stored session timeline contains invalid data.");
  }
  const revision = kind === "actual" && row.source === "legacy"
    ? actualVersion({ id: row.legacy_id, date: row.date, data: row.data, mutation_revision: row.revision }) : row.revision;
  return { date: row.date, source: row.source, legacy_id: row.legacy_id, revision, data };
}

async function timeline(db, userId, kind, from, to, limit, offset) {
  const { query, params } = timelineQuery(userId, kind, from, to);
  return transaction(db, async (conn) => {
    const [{ total }] = await all(conn, `${query} SELECT COUNT(*) AS total FROM entries`, params);
    const rows = await all(conn, `${query} SELECT * FROM entries
      ORDER BY date DESC, source ASC, legacy_id ASC LIMIT ? OFFSET ?`, [...params, limit, offset]);
    const items = rows.map((row) => timelineItem(kind, row));
    const nextOffset = offset + items.length;
    const hasMore = nextOffset < total;
    return { kind, items, pagination: { limit, offset, total, hasMore, nextOffset: hasMore ? nextOffset : null } };
  }, "DEFERRED");
}

async function exportDays(db, userId) {
  return transaction(db, async (conn) => {
    const result = {};
    let count = 0;
    let bytes = 0;
    for (const kind of ["plan", "actual"]) {
      const { query, params } = timelineQuery(userId, kind);
      const [size] = await all(conn, `${query} SELECT COUNT(*) AS count,
        COALESCE(SUM(LENGTH(CAST(data AS BLOB))), 0) AS bytes FROM entries`, params);
      count += size.count;
      bytes += size.bytes;
      if (count > 10000 || bytes > 20 * 1024 * 1024) {
        throw failure(413, "Session export exceeds the size limit.");
      }
      const rows = await all(conn, `${query} SELECT * FROM entries ORDER BY date DESC, source ASC, legacy_id ASC`, params);
      result[kind] = rows.map((row) => timelineItem(kind, row));
    }
    const output = {
      version: "SESSION_DATA_EXPORT v1",
      exported_at: new Date().toISOString(),
      limitations: [
        "Not a restorable backup. Uploads, exercise registry, provider associations, import idempotency and other application data are not included.",
      ],
      plans: result.plan,
      actuals: result.actual,
    };
    if (Buffer.byteLength(JSON.stringify(output)) > 20 * 1024 * 1024) {
      throw failure(413, "Session export exceeds the size limit.");
    }
    return output;
  }, "DEFERRED");
}

async function nextRevision(conn) {
  await run(conn, "UPDATE session_v2_revision_counter SET value = value + 1 WHERE id = 1");
  const [{ value }] = await all(conn, "SELECT value FROM session_v2_revision_counter WHERE id = 1");
  return value;
}

async function validateReferences(conn, userId, kind, day) {
  const entries = kind === "plan"
    ? day.sessions.flatMap((session) => session.exercises)
    : day.sessions.flatMap((session) => session.sets);
  const personalIds = new Set();
  for (const entry of entries) {
    const definition = entry.exercise_id ? definitions.get(entry.exercise_id) : null;
    if (entry.exercise_id && !definition) throw failure(400, "Exercise definition not found.");
    if (entry.variant_id && !definition?.variants?.some((variant) => variant.id === entry.variant_id)) {
      throw failure(400, "Exercise variant not found.");
    }
    if (entry.personal_exercise_id) personalIds.add(entry.personal_exercise_id);
  }
  const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
  if (personalIds.size && !tables.has("personal_exercises")) throw failure(400, "Personal exercise not found.");
  for (const id of personalIds) {
    if (!(await all(conn, "SELECT 1 FROM personal_exercises WHERE user_id = ? AND id = ?", [userId, id])).length) {
      throw failure(400, "Personal exercise not found.");
    }
  }
  if (kind === "plan" && day.strategy_ref) {
    const [version] = tables.has("masterplan_versions") ? await all(conn,
      "SELECT snapshot FROM masterplan_versions WHERE user_id = ? AND plan_id = ? AND version = ?",
      [userId, day.strategy_ref.plan_id, day.strategy_ref.revision]) : [];
    if (!version) {
      throw failure(400, "Masterplan revision not found.");
    }
    if (day.strategy_ref.phase_id) {
      const snapshot = JSON.parse(version.snapshot);
      const phases = snapshot?.data?.training?.macrocycle;
      if (!Array.isArray(phases) || !phases.some((phase) => phase.phase_id === day.strategy_ref.phase_id)) {
        throw failure(400, "Masterplan phase not found.");
      }
    }
  }
}

async function save(db, userId, kind, day, expected) {
  return transaction(db, (conn) => saveInTransaction(conn, userId, kind, day, expected));
}

async function saveInTransaction(conn, userId, kind, day, expected, allowWorkoutLinkChange = false) {
  if (!["plan", "actual"].includes(kind) || !validateSessionDay(kind, day)) {
    throw failure(400, "Invalid versioned session day.");
  }
  if (!Number.isSafeInteger(expected) || expected < 0) throw failure(400, "A session day revision is required.");
  const data = JSON.stringify(day);
  if (Buffer.byteLength(data) > 256 * 1024) throw failure(413, "A session day exceeds 256 KiB.");
  const current = await get(conn, userId, kind, day.date);
  if (current.revision !== expected) throw failure(409, "Session day changed; reload it before saving.");
  if (current.day && !validateSessionDay(kind, current.day)) {
    throw failure(409, "Stored session data is incompatible; it was not changed.");
  }
  assertDayOpenFieldsPreserved(kind, current.day, day);
  validateChanged(day, current.day, kind === "plan" ? v2PlanRules : v2ActualRules);
  const legacy = kind === "plan" ? "daily_plans" : "actuals";
  if ((await all(conn, `SELECT 1 FROM ${legacy} WHERE user_id = ? AND date = ? LIMIT 1`, [userId, day.date])).length) {
    throw failure(409, "A legacy day already exists; explicit conversion is required.");
  }
  await validateReferences(conn, userId, kind, day);
  if (kind === "plan") {
    if (!allowWorkoutLinkChange) {
      const before = new Map((current.day?.sessions ?? []).map((session) => [session.session_id, session.workout_link ?? null]));
      const after = new Map(day.sessions.map((session) => [session.session_id, session.workout_link ?? null]));
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        if (!isDeepStrictEqual(before.get(id) ?? null, after.get(id) ?? null)) {
          throw failure(409, "Workout links require an explicit link action.");
        }
      }
    }
    const ids = new Set(day.sessions.map((session) => session.session_id));
    const previous = await all(conn, "SELECT session_id FROM session_v2_planned_ids WHERE user_id = ? AND date = ?",
      [userId, day.date]);
    for (const { session_id: sessionId } of previous.filter((item) => !ids.has(item.session_id))) {
      const links = await all(conn, "SELECT 1 FROM session_v2_actual_links WHERE user_id = ? AND planned_session_id = ? LIMIT 1",
        [userId, sessionId]);
      if (links.length) throw failure(409, "A planned session is linked to an actual session.");
    }
    for (const session of day.sessions) {
      const existing = await all(conn, "SELECT date FROM session_v2_planned_ids WHERE user_id = ? AND session_id = ?",
        [userId, session.session_id]);
      if (existing.length && existing[0].date !== day.date) throw failure(409, "Planned session ID is already in use.");
    }
    await run(conn, "DELETE FROM session_v2_planned_ids WHERE user_id = ? AND date = ?", [userId, day.date]);
    for (const session of day.sessions) {
      await run(conn, "INSERT INTO session_v2_planned_ids (user_id, session_id, date) VALUES (?, ?, ?)",
        [userId, session.session_id, day.date]);
    }
  } else {
    const currentProviders = await all(conn, `SELECT provider, account_id, external_id, session_id
      FROM session_v2_provider_refs WHERE user_id = ? AND date = ?`, [userId, day.date]);
    for (const previous of currentProviders) {
      const session = day.sessions.find((item) => item.session_id === previous.session_id);
      const provider = session?.provider_activity;
      if (!provider || provider.provider !== previous.provider || provider.account_id !== previous.account_id ||
          provider.external_id !== previous.external_id) {
        throw failure(409, "A provider activity identity cannot be removed or changed by replacing a day.");
      }
    }
    for (const session of day.sessions) {
      const existingSession = await all(conn, "SELECT date FROM session_v2_actual_ids WHERE user_id = ? AND session_id = ?",
        [userId, session.session_id]);
      if (existingSession.length && existingSession[0].date !== day.date) {
        throw failure(409, "Actual session ID is already in use.");
      }
      for (const set of session.sets) {
        const existingSet = await all(conn, `SELECT date, session_id FROM session_v2_actual_set_ids
          WHERE user_id = ? AND set_id = ?`, [userId, set.set_id]);
        if (existingSet.length && (existingSet[0].date !== day.date || existingSet[0].session_id !== session.session_id)) {
          throw failure(409, "Actual set ID is already in use.");
        }
      }
      if (session.planned_session_id) {
        const target = await all(conn, "SELECT date FROM session_v2_planned_ids WHERE user_id = ? AND session_id = ?",
          [userId, session.planned_session_id]);
        if (!target.length) throw failure(400, "Planned session not found.");
      }
      if (session.provider_activity) {
        const item = session.provider_activity;
        const existing = await all(conn, `SELECT date, session_id FROM session_v2_provider_refs
          WHERE user_id = ? AND provider = ? AND account_id = ? AND external_id = ?`,
        [userId, item.provider, item.account_id, item.external_id]);
        if (existing.length && (existing[0].date !== day.date || existing[0].session_id !== session.session_id)) {
          throw failure(409, "Provider activity is already linked to another session.");
        }
      }
    }
    await run(conn, "DELETE FROM session_v2_actual_links WHERE user_id = ? AND date = ?", [userId, day.date]);
    await run(conn, "DELETE FROM session_v2_actual_set_ids WHERE user_id = ? AND date = ?", [userId, day.date]);
    await run(conn, "DELETE FROM session_v2_actual_ids WHERE user_id = ? AND date = ?", [userId, day.date]);
    for (const session of day.sessions) {
      await run(conn, "INSERT INTO session_v2_actual_ids (user_id, session_id, date) VALUES (?, ?, ?)",
        [userId, session.session_id, day.date]);
      for (const set of session.sets) {
        await run(conn, `INSERT INTO session_v2_actual_set_ids (user_id, set_id, date, session_id) VALUES (?, ?, ?, ?)`,
          [userId, set.set_id, day.date, session.session_id]);
      }
      if (session.planned_session_id) {
        await run(conn, `INSERT INTO session_v2_actual_links (user_id, date, session_id, planned_session_id)
          VALUES (?, ?, ?, ?)`, [userId, day.date, session.session_id, session.planned_session_id]);
      }
      if (session.provider_activity) {
        const item = session.provider_activity;
        await run(conn, `INSERT OR IGNORE INTO session_v2_provider_refs (user_id, provider, account_id, external_id, date, session_id)
          VALUES (?, ?, ?, ?, ?, ?)`, [userId, item.provider, item.account_id, item.external_id, day.date, session.session_id]);
      }
    }
  }
  const revision = await nextRevision(conn);
  await run(conn, `INSERT INTO session_v2_days (user_id, kind, date, data, revision) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, kind, date) DO UPDATE SET data = excluded.data, revision = excluded.revision`,
  [userId, kind, day.date, data, revision]);
  return { day, revision };
}

async function setWorkoutLink(db, userId, date, sessionId, link, expected) {
  if (!validDate(date) || typeof sessionId !== "string" ||
      !Number.isSafeInteger(expected) || expected < 1 || (link !== null && (!link || typeof link !== "object"))) {
    throw failure(400, "A session, workout link and current revision are required.");
  }
  return transaction(db, async (conn) => {
    const current = await get(conn, userId, "plan", date);
    if (current.revision !== expected) throw failure(409, "Session day changed; reload it before linking.");
    const day = current.day;
    const session = day?.sessions.find((item) => item.session_id === sessionId);
    if (!session) throw failure(404, "Planned session not found.");
    const updated = { ...day, sessions: day.sessions.map((item) =>
      item.session_id === sessionId ? { ...item, workout_link: link } : item) };
    if (!validateSessionDay("plan", updated)) throw failure(400, "Invalid workout link.");
    if (link) {
      const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
      if (!tables.has("planner_workouts") || !(await all(conn,
        "SELECT 1 FROM planner_workouts WHERE user_id = ? AND workout_id = ?", [userId, link.workout_id])).length) {
        throw failure(400, "Workout not found.");
      }
      if (link.uid && (!tables.has("planner_scheduled_workouts") || !(await all(conn,
        `SELECT 1 FROM planner_scheduled_workouts WHERE user_id = ? AND uid = ? AND workout_id = ? AND event_id = ?`,
        [userId, link.uid, link.workout_id, link.event_id])).length)) {
        throw failure(400, "Scheduled workout not found.");
      }
    }
    return saveInTransaction(conn, userId, "plan", updated, expected, true);
  });
}

function validateMove(sourceDate, destinationDate, sourceRevision, destinationRevision, swap) {
  if (!validDate(sourceDate) || !validDate(destinationDate) || sourceDate === destinationDate ||
      !Number.isSafeInteger(sourceRevision) || sourceRevision < 0 ||
      !Number.isSafeInteger(destinationRevision) || destinationRevision < 0 || typeof swap !== "boolean") {
    throw failure(400, "Valid dates, source and destination revisions, and swap are required.");
  }
}

async function prepareMove(conn, userId, sourceDate, destinationDate, sourceRevision, destinationRevision, swap) {
  const source = await get(conn, userId, "plan", sourceDate);
  const destination = await get(conn, userId, "plan", destinationDate);
  if (source.revision !== sourceRevision || destination.revision !== destinationRevision) {
    throw failure(409, "Session day changed; reload it before moving.");
  }
  if (!source.day) throw failure(404, "Planned day not found.");
  if (Boolean(destination.day) !== swap) throw failure(409, "The destination does not match the requested move.");
  if ((await all(conn, "SELECT 1 FROM daily_plans WHERE user_id = ? AND date = ? LIMIT 1",
    [userId, destinationDate])).length) {
    throw failure(409, "A legacy day already exists at the destination.");
  }
  const [plannerTable] = await all(conn,
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'planner_scheduled_workouts'");
  const links = [];
  for (const day of [source.day, destination.day].filter(Boolean)) {
    for (const session of day.sessions) {
      const actuals = await all(conn, `SELECT date, session_id FROM session_v2_actual_links
        WHERE user_id = ? AND planned_session_id = ? ORDER BY date, session_id`, [userId, session.session_id]);
      if (session.workout_link || actuals.length) {
        const [scheduled] = session.workout_link?.uid && plannerTable ? await all(conn,
          `SELECT date, workout_id, event_id FROM planner_scheduled_workouts WHERE user_id = ? AND uid = ?`,
          [userId, session.workout_link.uid]) : [];
        links.push({ session_id: session.session_id, from: day.date,
          to: day.date === sourceDate ? destinationDate : sourceDate,
          workout_link: session.workout_link ?? null, scheduled_event: scheduled ?? null, linked_actuals: actuals });
      }
    }
  }
  return { source, destination, links };
}

async function previewMove(db, userId, sourceDate, destinationDate, sourceRevision, destinationRevision, swap) {
  validateMove(sourceDate, destinationDate, sourceRevision, destinationRevision, swap);
  return transaction(db, async (conn) => {
    const { links } = await prepareMove(conn, userId, sourceDate, destinationDate, sourceRevision, destinationRevision, swap);
    return { affectedLinks: links,
      warning: "External events and actual sessions will not be moved or changed. Event status is based on MetricCore's saved association and is not checked with the provider." };
  }, "DEFERRED");
}

async function movePlan(db, userId, sourceDate, destinationDate, sourceRevision, destinationRevision, swap, expectedLinks) {
  validateMove(sourceDate, destinationDate, sourceRevision, destinationRevision, swap);
  if (!Array.isArray(expectedLinks)) throw failure(400, "A reviewed move preview is required.");
  return transaction(db, async (conn) => {
    const { source, destination, links } = await prepareMove(conn, userId, sourceDate, destinationDate,
      sourceRevision, destinationRevision, swap);
    if (canonicalJson(links) !== canonicalJson(expectedLinks)) throw failure(409, "Affected links changed; review the move again.");
    const moved = { ...source.day, date: destinationDate, status: "updated" };
    const swapped = destination.day ? { ...destination.day, date: sourceDate, status: "updated" } : null;
    await run(conn, "DELETE FROM session_v2_days WHERE user_id = ? AND kind = 'plan' AND date IN (?, ?)",
      [userId, sourceDate, destinationDate]);
    await run(conn, `UPDATE session_v2_planned_ids SET date = CASE date WHEN ? THEN ? ELSE ? END
      WHERE user_id = ? AND date IN (?, ?)`,
    [sourceDate, destinationDate, sourceDate, userId, sourceDate, destinationDate]);
    const revision = await nextRevision(conn);
    await run(conn, "INSERT INTO session_v2_days VALUES (?, 'plan', ?, ?, ?)",
      [userId, destinationDate, JSON.stringify(moved), revision]);
    let swappedRevision = null;
    if (swapped) {
      swappedRevision = await nextRevision(conn);
      await run(conn, "INSERT INTO session_v2_days VALUES (?, 'plan', ?, ?, ?)",
        [userId, sourceDate, JSON.stringify(swapped), swappedRevision]);
    }
    return { day: moved, revision, swappedDay: swapped, swappedRevision, affectedLinks: links };
  });
}

async function importActivity(db, userId, date, session) {
  const candidate = { version: "DAILY_ACTUALS v2", date, sessions: [session] };
  if (!validateSessionDay("actual", candidate) || !session.provider_activity) {
    throw failure(400, "A valid session with a provider activity identity is required.");
  }
  const { provider, account_id: accountId, external_id: externalId } = session.provider_activity;
  const payload = JSON.stringify(session);
  if (Buffer.byteLength(payload) > 256 * 1024) throw failure(413, "An imported session exceeds 256 KiB.");
  return transaction(db, async (conn) => {
    const [existing] = await all(conn, `SELECT date, session_id, payload FROM session_v2_imports
      WHERE user_id = ? AND provider = ? AND account_id = ? AND external_id = ?`,
    [userId, provider, accountId, externalId]);
    if (existing) {
      if (existing.date !== date || !isDeepStrictEqual(JSON.parse(existing.payload), JSON.parse(payload))) {
        throw failure(409, "Provider activity was already imported with different data.");
      }
      const current = await get(conn, userId, "actual", existing.date);
      if (!current.day || !current.day.sessions.some((item) => item.session_id === existing.session_id)) {
        throw new Error("Imported provider activity is missing its session.");
      }
      return { ...current, imported: false };
    }
    const [reference] = await all(conn, `SELECT 1 FROM session_v2_provider_refs
      WHERE user_id = ? AND provider = ? AND account_id = ? AND external_id = ?`,
    [userId, provider, accountId, externalId]);
    if (reference) throw failure(409, "Provider activity is already linked to a session.");
    const current = await get(conn, userId, "actual", date);
    const day = current.day
      ? { ...current.day, sessions: [...current.day.sessions, session] }
      : candidate;
    const result = await saveInTransaction(conn, userId, "actual", day, current.revision);
    await run(conn, `INSERT INTO session_v2_imports
      (user_id, provider, account_id, external_id, date, session_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, provider, accountId, externalId, date, session.session_id, payload]);
    return { ...result, imported: true };
  });
}

module.exports = { initialize, get, timeline, exportDays, save, setWorkoutLink, previewMove, movePlan, importActivity };

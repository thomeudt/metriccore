const { randomUUID } = require("node:crypto");
const { all, run, transaction } = require("./dailyPlanStore");
const { validateSessionDay } = require("../schemas/sessionV2");

function conflict(message) {
  const error = new Error(message);
  error.status = 409;
  return error;
}

async function ensureGuard(conn) {
  const [table] = await all(conn, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2_days'");
  await run(conn, `CREATE TABLE IF NOT EXISTS session_v2_external_writes (
    user_id TEXT NOT NULL, target_type TEXT NOT NULL, target_value TEXT NOT NULL,
    operation_id TEXT NOT NULL, state TEXT NOT NULL, details TEXT NOT NULL,
    PRIMARY KEY (user_id, target_type, target_value)
  )`);
  return Boolean(table);
}

async function assertNoExternalWrite(conn, userId, uid, eventId) {
  await ensureGuard(conn);
  const [row] = await all(conn, `SELECT 1 FROM session_v2_external_writes WHERE user_id = ? AND
    state IN ('prepared', 'inflight', 'uncertain') AND
    ((target_type = 'uid' AND target_value = ?) OR (target_type = 'event' AND target_value = ?)) LIMIT 1`,
  [userId, uid ?? "", eventId == null ? "" : String(eventId)]);
  if (row) throw conflict("An external event write is unresolved; inspect it before linking or changing the workout.");
}

async function assertNoPendingWorkoutSync(conn, userId, uid, eventId) {
  const [table] = await all(conn,
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2_workout_sync'");
  if (!table) return;
  const [pending] = await all(conn, `SELECT 1 FROM session_v2_workout_sync WHERE user_id = ?
    AND state IN ('prepared', 'inflight', 'uncertain')
    AND ((? IS NOT NULL AND uid = ?) OR (? IS NOT NULL AND event_id = ?)) LIMIT 1`,
  [userId, uid, uid, eventId, eventId]);
  if (pending) throw conflict("The event has an unresolved session synchronization.");
}

async function reserveLegacyEventWrite(db, userId, type, value, details = {}, existingOperationId = null) {
  return transaction(db, async (conn) => {
    const hasSessionDays = await ensureGuard(conn);
    if (existingOperationId) {
      const [parent] = await all(conn, `SELECT 1 FROM session_v2_external_writes
        WHERE user_id=? AND operation_id=? AND state='prepared'`, [userId, existingOperationId]);
      if (!parent) throw conflict("The prepared external write was cancelled; nothing was sent.");
    }
    const rows = hasSessionDays
      ? await all(conn, "SELECT data FROM session_v2_days WHERE user_id=? AND kind='plan'", [userId]) : [];
    for (const row of rows) {
      let day;
      try { day = JSON.parse(row.data); } catch { throw conflict("Stored session data is incompatible."); }
      if (!validateSessionDay("plan", day)) throw conflict("Stored session data is incompatible.");
      if (day.sessions.some((session) => session.workout_link?.provider === "intervals" &&
        (type === "uid" ? session.workout_link.uid === value : String(session.workout_link.event_id) === value))) {
        throw conflict("This event is linked to a planned session; change it through the session workflow.");
      }
    }
    await assertNoPendingWorkoutSync(conn, userId, type === "uid" ? value : null,
      type === "event" ? value : null);
    const [existing] = await all(conn, `SELECT state FROM session_v2_external_writes
      WHERE user_id=? AND target_type=? AND target_value=?`, [userId, type, value]);
    if (existing && existing.state !== "released") throw conflict("A previous external event write is unresolved.");
    if (existing) await run(conn, `DELETE FROM session_v2_external_writes
      WHERE user_id=? AND target_type=? AND target_value=? AND state='released'`, [userId, type, value]);
    const operationId = existingOperationId || randomUUID();
    await run(conn, "INSERT INTO session_v2_external_writes VALUES (?, ?, ?, ?, 'prepared', ?)",
      [userId, type, value, operationId, JSON.stringify(details)]);
    return operationId;
  });
}

async function markLegacyEventSending(db, userId, operationId) {
  if (!operationId) return;
  return transaction(db, async (conn) => {
    const result = await run(conn, `UPDATE session_v2_external_writes SET state='inflight'
      WHERE user_id=? AND operation_id=? AND state='prepared'`, [userId, operationId]);
    if (!result.changes) throw conflict("The prepared external write was cancelled; nothing was sent.");
  });
}

async function resolveLegacyEventWrite(db, userId, type, value, operationId, prepared) {
  return transaction(db, async (conn) => {
    await ensureGuard(conn);
    const [row] = await all(conn, `SELECT state FROM session_v2_external_writes
      WHERE user_id=? AND target_type=? AND target_value=? AND operation_id=?`, [userId, type, value, operationId]);
    if (!row || (prepared ? row.state !== "prepared" : !["inflight", "uncertain"].includes(row.state))) {
      throw conflict("The external write is no longer in the expected state.");
    }
    if (prepared) {
      await run(conn, "DELETE FROM session_v2_external_writes WHERE user_id=? AND operation_id=?", [userId, operationId]);
    } else {
      await run(conn, "UPDATE session_v2_external_writes SET state='released' WHERE user_id=? AND operation_id=?",
        [userId, operationId]);
    }
  });
}

async function settleLegacyEventWrite(db, userId, operationId, confirmed) {
  if (!operationId) return;
  return transaction(db, async (conn) => {
    if (confirmed) {
      await run(conn, "DELETE FROM session_v2_external_writes WHERE user_id=? AND operation_id=?", [userId, operationId]);
    } else {
      await run(conn, "UPDATE session_v2_external_writes SET state='uncertain' WHERE user_id=? AND operation_id=?",
        [userId, operationId]);
    }
  });
}

async function getLegacyEventWrite(db, userId, type, value) {
  return transaction(db, async (conn) => {
    await ensureGuard(conn);
    const [row] = await all(conn, `SELECT operation_id, state, details FROM session_v2_external_writes
      WHERE user_id=? AND target_type=? AND target_value=?`, [userId, type, value]);
    return row ? { ...row, details: JSON.parse(row.details) } : null;
  }, "DEFERRED");
}

module.exports = { assertNoExternalWrite, assertNoPendingWorkoutSync, reserveLegacyEventWrite, markLegacyEventSending,
  settleLegacyEventWrite, getLegacyEventWrite, resolveLegacyEventWrite };

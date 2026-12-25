const { createHash } = require("node:crypto");
const { actualRules, validateChanged } = require("./domainValidation");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function version(row) {
  return createHash("sha256").update(JSON.stringify([row.id, row.date, row.data])).digest("hex");
}

function validateKeys(value) {
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (forbidden.has(key)) throw failure(400, "Unsupported field.");
    validateKeys(nested);
  }
}

function merge(old, patch) {
  const value = { ...old };
  const before = {};
  for (const [key, next] of Object.entries(patch)) {
    const previous = old[key];
    if (isObject(next)) {
      if (previous !== undefined && previous !== null && !isObject(previous)) {
        throw failure(409, "Stored training entry has an incompatible field; it was not changed.");
      }
      const nested = merge(isObject(previous) ? previous : {}, next);
      value[key] = nested.value;
      before[key] = nested.before;
    } else {
      value[key] = next;
      before[key] = previous ?? null;
    }
  }
  return { value, before };
}

function all(db, sql, params) {
  return new Promise((resolve, reject) =>
    db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)));
}

function run(db, sql, params) {
  return new Promise((resolve, reject) =>
    db.run(sql, params, function (error) { error ? reject(error) : resolve(this); }));
}

async function patchDay(db, userId, date, changes, append) {
  if (!isObject(changes) || Object.hasOwn(changes, "date")) {
    throw failure(400, "Expected changes without a date field.");
  }
  validateKeys(changes);
  if (isObject(changes.gym) && Object.hasOwn(changes.gym, "volume_kg")) {
    throw failure(400, "Gym volume is calculated from sets.");
  }
  if (typeof append !== "boolean") throw failure(400, "Invalid append flag.");
  if (append && (!isObject(changes.gym) || !Array.isArray(changes.gym.sets))) {
    throw failure(400, "Gym sets are required for append.");
  }

  for (let attempt = 0; attempt < 20; attempt++) {
    const rows = await all(db, "SELECT id, date, data FROM actuals WHERE user_id = ? AND date = ? ORDER BY id LIMIT 2", [userId, date]);
    if (rows.length > 1) throw failure(409, "Multiple entries exist for this date. Select an entry by ID.");
    const row = rows[0];
    let old = { date };
    if (row) {
      try { old = JSON.parse(row.data); }
      catch { throw failure(409, "Stored training entry is invalid; it was not changed."); }
      if (!isObject(old) || (old.date !== undefined && old.date !== date)) {
        throw failure(409, "Stored training entry has an inconsistent date; it was not changed.");
      }
      old = { ...old, date };
    }
    let delta = changes;
    if (append) {
      if (old.gym !== undefined && old.gym !== null && !isObject(old.gym)) {
        throw failure(409, "Stored gym data is invalid; it was not changed.");
      }
      const sets = isObject(old.gym) ? old.gym.sets : undefined;
      if (sets !== undefined && sets !== null && !Array.isArray(sets)) {
        throw failure(409, "Stored gym sets are invalid; they were not changed.");
      }
      delta = { ...changes, gym: { ...changes.gym, sets: [...(sets ?? []), ...changes.gym.sets] } };
    }
    const { value, before } = merge(old, delta);
    validateChanged(value, old, actualRules);
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > 256 * 1024) throw failure(413, "A training entry exceeds 256 KiB.");
    if (!row) {
      const result = await run(db, `INSERT INTO actuals (date, data, user_id)
        SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM actuals WHERE user_id = ? AND date = ?)`,
      [date, data, userId, userId, date]);
      if (result.changes) return { date, id: result.lastID, before, after: delta };
    } else {
      const result = await run(db, `UPDATE actuals SET data = ?
        WHERE id = ? AND user_id = ? AND date = ? AND data = ?
        AND (SELECT COUNT(*) FROM actuals WHERE user_id = ? AND date = ?) = 1`,
      [data, row.id, userId, date, row.data, userId, date]);
      if (result.changes) return { date, id: row.id, before, after: delta };
    }
  }
  throw failure(409, "Training entry is changing frequently; retry the operation.");
}

module.exports = { patchDay, version };

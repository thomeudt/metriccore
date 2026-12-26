const { createHash } = require("node:crypto");
const { actualRules, validateChanged } = require("./domainValidation");
const { assertLegacyDocument } = require("./sessionVersionGuard");
const { transaction } = require("./dailyPlanStore");
const { assertPatchArraysPreserved } = require("./retainedFields");
const { assertNewDayFormat, assertLegacyCutoverWrite } = require("./sessionCutover");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const validSetElements = (sets) => sets.every(isObject);
const forbidden = new Set(["__proto__", "prototype", "constructor"]);

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function version(row) {
  if (!Number.isSafeInteger(row.mutation_revision) || row.mutation_revision < 0) {
    throw new Error("Missing actuals mutation revision.");
  }
  return createHash("sha256").update(JSON.stringify([row.id, row.date, row.data, row.mutation_revision])).digest("hex");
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

async function patchDay(db, userId, date, changes, append, expected) {
  if (!isObject(changes) || Object.hasOwn(changes, "date")) {
    throw failure(400, "Expected changes without a date field.");
  }
  assertLegacyDocument(changes);
  validateKeys(changes);
  if (isObject(changes.gym) && Object.hasOwn(changes.gym, "volume_kg")) {
    throw failure(400, "Gym volume is calculated from sets.");
  }
  if (typeof append !== "boolean") throw failure(400, "Invalid append flag.");
  if (append && (!isObject(changes.gym) || !Array.isArray(changes.gym.sets))) {
    throw failure(400, "Gym sets are required for append.");
  }
  if (append && !validSetElements(changes.gym.sets)) {
    throw failure(400, "Gym sets must be objects.");
  }

  return transaction(db, async (conn) => {
    assertLegacyCutoverWrite(date);
    const rows = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE user_id = ? AND date = ? ORDER BY id LIMIT 2", [userId, date]);
    if (rows.length > 1) throw failure(409, "Multiple entries exist for this date. Select an entry by ID.");
    const row = rows[0];
    if ((row ? version(row) : "0") !== expected) {
      throw failure(409, "Training entry changed; reload it before updating.");
    }
    if (!row) await assertNewDayFormat(conn, date, "legacy");
    let old = { date };
    if (row) {
      try { old = JSON.parse(row.data); }
      catch { throw failure(409, "Stored training entry is invalid; it was not changed."); }
      assertLegacyDocument(old);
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
    const safetyChanges = append ? { ...changes, gym: { ...changes.gym } } : changes;
    if (append) delete safetyChanges.gym.sets;
    const { value, before } = merge(old, delta);
    validateChanged(value, old, actualRules);
    assertPatchArraysPreserved(old, safetyChanges);
    if (!append && isObject(changes.gym) && Object.hasOwn(changes.gym, "sets")) {
      throw failure(409, "Gym sets require explicit revision-checked set operations.");
    }
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > 256 * 1024) throw failure(413, "A training entry exceeds 256 KiB.");
    if (!row) {
      const result = await run(conn, `INSERT INTO actuals (date, data, user_id)
        SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM actuals WHERE user_id = ? AND date = ?)`,
      [date, data, userId, userId, date]);
      if (!result.changes) throw failure(409, "Training entry changed; reload it before updating.");
      const [saved] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [result.lastID]);
      return { date, id: result.lastID, before, after: delta, revision: version(saved) };
    } else {
      const result = await run(conn, `UPDATE actuals SET data = ?
        WHERE id = ? AND user_id = ? AND date = ? AND mutation_revision = ?
        AND (SELECT COUNT(*) FROM actuals WHERE user_id = ? AND date = ?) = 1`,
      [data, row.id, userId, date, row.mutation_revision, userId, date]);
      if (!result.changes) throw failure(409, "Training entry changed; reload it before updating.");
      const [saved] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [row.id]);
      return { date, id: row.id, before, after: delta, revision: version(saved) };
    }
  });
}

async function updateSets(db, userId, id, expected, operations) {
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > 1000) {
    throw failure(400, "Expected 1–1000 explicit set operations.");
  }
  return transaction(db, async (conn) => {
  const [row] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ? AND user_id = ?", [id, userId]);
  if (!row) throw failure(404, "Training entry not found.");
  assertLegacyCutoverWrite(row.date);
  if (expected !== version(row)) throw failure(409, "Training entry changed; reload it before updating sets.");
  let day;
  try { day = JSON.parse(row.data); }
  catch { throw failure(409, "Stored training entry is invalid; it was not changed."); }
  assertLegacyDocument(day);
  if (!isObject(day) || (day.date !== undefined && day.date !== row.date) ||
      (day.gym != null && !isObject(day.gym)) ||
      (day.gym?.sets != null && !Array.isArray(day.gym.sets))) {
    throw failure(409, "Stored gym sets are invalid; they were not changed.");
  }
  const sets = [...(day.gym?.sets ?? [])];
  for (const operation of operations) {
    if (!isObject(operation) || !Number.isSafeInteger(operation.index) || operation.index < 0 ||
        !["update", "insert", "remove"].includes(operation.op)) {
      throw failure(400, "Invalid set operation.");
    }
    const keys = operation.op === "update" ? ["op", "index", "changes"]
      : operation.op === "insert" ? ["op", "index", "set"] : ["op", "index"];
    if (Object.keys(operation).some((key) => !keys.includes(key))) throw failure(400, "Invalid set operation.");
    if (operation.op === "insert") {
      if (operation.index > sets.length || !isObject(operation.set)) throw failure(400, "Invalid set insertion.");
      validateKeys(operation.set);
      sets.splice(operation.index, 0, operation.set);
    } else {
      if (operation.index >= sets.length || !isObject(sets[operation.index])) {
        throw failure(409, "Set index no longer identifies an editable set.");
      }
      if (operation.op === "remove") sets.splice(operation.index, 1);
      else {
        if (!isObject(operation.changes) || !Object.keys(operation.changes).length) {
          throw failure(400, "Expected explicit set changes.");
        }
        validateKeys(operation.changes);
        assertPatchArraysPreserved(sets[operation.index], operation.changes);
        sets[operation.index] = merge(sets[operation.index], operation.changes).value;
      }
    }
  }
  const updated = { ...day, gym: { ...day.gym, sets } };
  validateChanged(updated, day, actualRules);
  const data = JSON.stringify(updated);
  if (Buffer.byteLength(data) > 256 * 1024) throw failure(413, "A training entry exceeds 256 KiB.");
  const result = await run(conn, "UPDATE actuals SET data = ? WHERE id = ? AND user_id = ? AND date = ? AND mutation_revision = ?",
    [data, id, userId, row.date, row.mutation_revision]);
  if (!result.changes) throw failure(409, "Training entry changed; reload it before updating sets.");
  const [saved] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [id]);
  return { revision: version(saved), data: updated };
  });
}

module.exports = { patchDay, updateSets, validSetElements, version };

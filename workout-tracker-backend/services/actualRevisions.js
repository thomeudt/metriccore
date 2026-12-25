const { all, run, transaction } = require("./dailyPlanStore");

async function ensureActualRevisions(db) {
  const [table] = await all(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'actuals'");
  if (!table) throw new Error("The actuals table is required for revision tracking.");
  const columns = await all(db, "PRAGMA table_info(actuals)");
  if (!columns.some((column) => column.name === "mutation_revision")) {
    await run(db, "ALTER TABLE actuals ADD COLUMN mutation_revision INTEGER NOT NULL DEFAULT 0");
  }
  await run(db, `CREATE TABLE IF NOT EXISTS actuals_revision_counter (
    id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL
  )`);
  await run(db, `INSERT OR IGNORE INTO actuals_revision_counter (id, value)
    SELECT 1, COALESCE(MAX(mutation_revision), 0) FROM actuals`);
  await run(db, `UPDATE actuals_revision_counter
    SET value = MAX(value, (SELECT COALESCE(MAX(mutation_revision), 0) FROM actuals)) WHERE id = 1`);
  for (const [operation, event] of [
    ["insert", "INSERT"], ["update", "UPDATE OF id, user_id, date, data"],
  ]) {
    await run(db, `CREATE TRIGGER IF NOT EXISTS actuals_revision_${operation}
      AFTER ${event} ON actuals
      BEGIN
        UPDATE actuals_revision_counter SET value = value + 1
          WHERE id = 1 AND value < 9007199254740991;
        SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'ACTUALS_REVISION_EXHAUSTED') END;
        UPDATE actuals SET mutation_revision = (SELECT value FROM actuals_revision_counter WHERE id = 1)
          WHERE id = NEW.id;
      END`);
  }
}

function initializeActualRevisions(db) {
  return transaction(db, ensureActualRevisions);
}

module.exports = { ensureActualRevisions, initializeActualRevisions };

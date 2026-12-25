const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

async function importActuals(database, userId, mode, items) {
  const ownsConnection = typeof database === "string";
  const db = ownsConnection
    ? await new Promise((resolve, reject) => {
      const connection = new sqlite3.Database(database, sqlite3.OPEN_READWRITE, (error) => {
        if (error) reject(error);
        else resolve(connection);
      });
    })
    : database;
  const run = promisify(db.run.bind(db));
  const get = promisify(db.get.bind(db));
  const close = promisify(db.close.bind(db));
  db.configure("busyTimeout", 5000);
  let transactionOpen = false;

  try {
    await run("BEGIN IMMEDIATE");
    transactionOpen = true;
    const v2Table = await get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
    if (v2Table) {
      const conflict = mode === "replace"
        ? await get("SELECT 1 FROM session_v2_days WHERE user_id = ? AND kind = 'actual' LIMIT 1", [userId])
        : null;
      if (conflict) {
        const error = new Error("Session v2 data exists; upgrade is required before replacing actuals.");
        error.status = 409;
        error.code = "SESSION_V2_UPGRADE_REQUIRED";
        throw error;
      }
    }
    if (mode === "replace") {
      await run("DELETE FROM actuals WHERE user_id = ?", [userId]);
    }

    const counts = { inserted: 0, updated: 0 };
    for (const { date, data } of items) {
      if (v2Table && await get(
        "SELECT 1 FROM session_v2_days WHERE user_id = ? AND kind = 'actual' AND date = ?",
        [userId, date],
      )) {
        const error = new Error("Session v2 data exists for an imported date; upgrade is required.");
        error.status = 409;
        error.code = "SESSION_V2_UPGRADE_REQUIRED";
        throw error;
      }
      const row = await get(
        "SELECT MIN(id) AS id, COUNT(*) AS count FROM actuals WHERE date = ? AND user_id = ?",
        [date, userId],
      );
      if (row.count > 1) {
        const error = new Error("Multiple entries exist for an imported date. Resolve them before merging.");
        error.status = 409;
        throw error;
      }
      if (row.count === 1) {
        await run("UPDATE actuals SET data = ? WHERE id = ? AND user_id = ?", [data, row.id, userId]);
        counts.updated++;
      } else {
        await run("INSERT INTO actuals (date, data, user_id) VALUES (?, ?, ?)", [date, data, userId]);
        counts.inserted++;
      }
    }
    await run("COMMIT");
    transactionOpen = false;
    return counts;
  } catch (error) {
    if (transactionOpen) await run("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (ownsConnection) await close();
  }
}

module.exports = { importActuals };

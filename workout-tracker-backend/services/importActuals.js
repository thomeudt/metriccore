const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { assertLegacyDocument, assertNoMisfiled } = require("./sessionVersionGuard");
const { all } = require("./dailyPlanStore");
const { version } = require("./actuals");
const { assertNewDayFormat, assertLegacyCutoverWrite } = require("./sessionCutover");

async function importActuals(database, userId, mode, items, expected, preview = false) {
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
    await run(preview ? "BEGIN" : "BEGIN IMMEDIATE");
    transactionOpen = true;
    for (const item of items) assertLegacyDocument(JSON.parse(item.data));
    if (mode === "replace") await assertNoMisfiled(db, all, userId, "actual");
    const v2Table = await get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
    if (v2Table) {
      const conflict = await get(`SELECT 1 FROM session_v2_days WHERE user_id = ? AND kind = 'actual'
        ${mode === "merge" ? "AND date IN (SELECT value FROM json_each(?))" : ""} LIMIT 1`,
      mode === "merge" ? [userId, JSON.stringify(items.map((item) => item.date))] : [userId]);
      if (conflict) {
        const error = new Error("Session v2 data exists; upgrade is required before replacing actuals.");
        error.status = 409;
        error.code = "SESSION_V2_UPGRADE_REQUIRED";
        throw error;
      }
    }
    const dates = JSON.stringify(items.map((item) => item.date));
    const where = `user_id = ?${mode === "merge" ? " AND date IN (SELECT value FROM json_each(?))" : ""}`;
    const params = mode === "merge" ? [userId, dates] : [userId];
    const size = await get(`SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(data AS BLOB))), 0) AS bytes
      FROM actuals WHERE ${where}`, params);
    if (size.count > 10000 || size.bytes > 20 * 1024 * 1024) {
      const error = new Error("Import snapshot exceeds the size limit.");
      error.status = 413;
      throw error;
    }
    const current = await all(db, `SELECT id, date, data, mutation_revision FROM actuals WHERE ${where} ORDER BY id`, params);
    if (!preview) {
      for (const row of current) assertLegacyCutoverWrite(row.date);
      for (const item of items) assertLegacyCutoverWrite(item.date);
    }
    const existingDates = new Set(current.map((row) => row.date));
    for (const item of items) {
      if (!existingDates.has(item.date)) await assertNewDayFormat(db, item.date, "legacy");
    }
    if (mode === "merge" && new Set(current.map((row) => row.date)).size !== current.length) {
      const error = new Error("Multiple entries exist for an imported date. Resolve them before merging.");
      error.status = 409;
      throw error;
    }
    const snapshot = current.map((row) => {
      let data;
      try { data = JSON.parse(row.data); }
      catch {
        const error = new Error("Invalid stored actuals require manual recovery before import.");
        error.status = 409;
        throw error;
      }
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          (data.date !== undefined && data.date !== row.date)) {
        const error = new Error("Invalid stored actuals require manual recovery before import.");
        error.status = 409;
        throw error;
      }
      assertLegacyDocument(data);
      return { id: row.id, date: row.date, revision: version(row) };
    });
    if (preview) {
      await run("COMMIT");
      transactionOpen = false;
      return { expected: snapshot };
    }
    if (!Array.isArray(expected)) {
      const error = new Error("Import requires a current preview.");
      error.status = 428;
      throw error;
    }
    const expectedById = new Map(expected.map((item) => [item?.id, item]));
    if (expectedById.size !== expected.length || expected.length !== snapshot.length ||
        snapshot.some((item) => {
          const other = expectedById.get(item.id);
          return other?.date !== item.date || other?.revision !== item.revision;
        })) {
      const error = new Error("Actuals changed since the import preview; review the import again.");
      error.status = 409;
      throw error;
    }
    if (mode === "replace") {
      await run("DELETE FROM actuals WHERE user_id = ?", [userId]);
    }

    const counts = { inserted: 0, updated: 0 };
    for (const { date, data } of items) {
      await assertNoMisfiled(db, all, userId, "actual", date, date);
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
    if (transactionOpen) await run("ROLLBACK").catch((rollbackError) => {
      console.error("[ACTUALS IMPORT] Rollback failed:", rollbackError.message);
    });
    throw error;
  } finally {
    if (ownsConnection) await close();
  }
}

module.exports = { importActuals };

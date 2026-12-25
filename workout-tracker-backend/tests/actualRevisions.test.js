const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { initializeActualRevisions } = require("../services/actualRevisions");
const { all, run } = require("../services/dailyPlanStore");

test("tracks writes from legacy SQL across reversions and reused row IDs", async () => {
  const db = new sqlite3.Database(":memory:");
  try {
    await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    await run(db, "INSERT INTO actuals VALUES (1, 'user', '2026-01-01', '{\"original\":true}')");
    await initializeActualRevisions(db);
    const read = async () => (await all(db, "SELECT data, mutation_revision FROM actuals WHERE id = 1"))[0];
    const first = await read();
    await run(db, "UPDATE actuals SET data = '{\"original\":false}' WHERE id = 1");
    const changed = await read();
    await run(db, "UPDATE actuals SET data = ? WHERE id = 1", [first.data]);
    const reverted = await read();
    expect(changed.mutation_revision).toBeGreaterThan(first.mutation_revision);
    expect(reverted.mutation_revision).toBeGreaterThan(changed.mutation_revision);
    expect(reverted.data).toBe(first.data);
    await run(db, "DELETE FROM actuals WHERE id = 1");
    await run(db, "INSERT INTO actuals (id, user_id, date, data) VALUES (1, 'user', '2026-01-01', ?)", [first.data]);
    expect((await read()).mutation_revision).toBeGreaterThan(reverted.mutation_revision);
    await initializeActualRevisions(db);
    expect(await read()).toEqual(expect.objectContaining({ data: first.data }));
  } finally {
    await promisify(db.close.bind(db))();
  }
});

test("rolls back both data and revision changes on transaction failure", async () => {
  const db = new sqlite3.Database(":memory:");
  try {
    await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    await initializeActualRevisions(db);
    await run(db, "INSERT INTO actuals (id, user_id, date, data) VALUES (1, 'user', '2026-01-01', '{}')");
    const before = await all(db, "SELECT data, mutation_revision FROM actuals");
    await run(db, "BEGIN");
    await run(db, "UPDATE actuals SET data = '{\"changed\":true}' WHERE id = 1");
    await run(db, "ROLLBACK");
    expect(await all(db, "SELECT data, mutation_revision FROM actuals")).toEqual(before);
  } finally {
    await promisify(db.close.bind(db))();
  }
});

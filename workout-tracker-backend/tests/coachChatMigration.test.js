const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { migrateCoachChat } = require("../services/identityStore");

describe("chat table migration", () => {
  let db;
  let exec;

  beforeEach(() => {
    db = new sqlite3.Database(":memory:");
    exec = promisify(db.exec.bind(db));
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
  });

  test.each([false, true])("is idempotent with existing tables: %s", async (existing) => {
    if (existing) {
      await exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE coach_conversations (id INTEGER PRIMARY KEY);
        CREATE TABLE coach_messages (id INTEGER PRIMARY KEY, conversation_id INTEGER REFERENCES coach_conversations(id));
        INSERT INTO coach_conversations VALUES (1);
        INSERT INTO coach_messages VALUES (1, 1);
      `);
    }
    await Promise.all([migrateCoachChat(db), migrateCoachChat(db)]);
    await migrateCoachChat(db);
    jest.resetModules();
    await require("../services/identityStore").migrateCoachChat(db);
    const tables = await new Promise((resolve, reject) => db.all(
      "SELECT name FROM sqlite_master WHERE name IN ('coach_messages', 'coach_conversations')",
      (error, rows) => error ? reject(error) : resolve(rows),
    ));
    expect(tables).toEqual([]);
  });

  test("fails closed and can retry when other tables reference chat", async () => {
    await exec(`
      CREATE TABLE coach_conversations (id INTEGER PRIMARY KEY);
      CREATE TABLE coach_messages (id INTEGER PRIMARY KEY, conversation_id INTEGER REFERENCES coach_conversations(id));
      CREATE TABLE other_data (conversation_id INTEGER REFERENCES coach_conversations(id));
      INSERT INTO coach_conversations VALUES (1);
      INSERT INTO coach_messages VALUES (1, 1);
      INSERT INTO other_data VALUES (1);
    `);
    await expect(migrateCoachChat(db)).rejects.toThrow("other_data references");
    const rows = await new Promise((resolve, reject) => db.all(
      "SELECT id FROM coach_messages", (error, result) => error ? reject(error) : resolve(result),
    ));
    expect(rows).toEqual([{ id: 1 }]);
    await exec("DROP TABLE other_data");
    await expect(migrateCoachChat(db)).resolves.toBeUndefined();
  });

  test("rolls back the first drop if the second fails", async () => {
    await exec(`
      CREATE TABLE coach_messages (id INTEGER PRIMARY KEY);
      INSERT INTO coach_messages VALUES (1);
      CREATE VIEW coach_conversations AS SELECT 1 AS id;
    `);
    await expect(migrateCoachChat(db)).rejects.toThrow();
    const row = await new Promise((resolve, reject) => db.get(
      "SELECT id FROM coach_messages", (error, result) => error ? reject(error) : resolve(result),
    ));
    expect(row).toEqual({ id: 1 });
  });
});

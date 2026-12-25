const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const sqlite3 = require("sqlite3");

const script = path.join(__dirname, "../db/migrate_add_user_id.js");

function dbRun(db, sql) {
  return new Promise((resolve, reject) =>
    db.run(sql, (error) => (error ? reject(error) : resolve())),
  );
}

function dbAll(db, sql) {
  return new Promise((resolve, reject) =>
    db.all(sql, (error, rows) => (error ? reject(error) : resolve(rows))),
  );
}

test("legacy migration requires an explicit user and preserves records", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-migration-"));
  const db = new sqlite3.Database(path.join(dir, "database.db"));
  try {
    await dbRun(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, date TEXT NOT NULL, data TEXT NOT NULL)");
    await dbRun(db, `INSERT INTO actuals VALUES (1, '2026-01-01', '{}')`);
    const env = { ...process.env };
    delete env.LEGACY_USER_ID;
    const missing = spawnSync(process.execPath, [script], { cwd: dir, env, encoding: "utf8" });
    expect(missing.status).toBe(1);
    expect((await dbAll(db, "PRAGMA table_info(actuals)")).some((row) => row.name === "user_id")).toBe(false);
    const migrated = spawnSync(process.execPath, [script], {
      cwd: dir, env: { ...env, LEGACY_USER_ID: "test'user" }, encoding: "utf8",
    });
    expect(migrated.status).toBe(0);
    expect(await dbAll(db, "SELECT id, user_id FROM actuals")).toEqual([{ id: 1, user_id: "test'user" }]);
  } finally {
    await new Promise((resolve, reject) => db.close((error) => (error ? reject(error) : resolve())));
    fs.rmSync(dir, { recursive: true });
  }
});

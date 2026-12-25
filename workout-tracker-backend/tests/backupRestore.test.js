const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { saveFtp } = require("../services/plannerStore");

function snapshot(db, destination) {
  return new Promise((resolve, reject) => {
    const backup = db.backup(destination, (error) => {
      if (error) return reject(error);
      backup.step(-1, (stepError, completed) => {
        backup.finish(() => {
          if (stepError) reject(stepError);
          else if (!completed) reject(new Error("SQLite backup did not complete"));
          else resolve();
        });
      });
    });
  });
}

test("restores a WAL snapshot and matching uploads into isolated paths", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-restore-"));
  const source = path.join(dir, "source.db");
  const backup = path.join(dir, "backup.db");
  const restored = path.join(dir, "restored.db");
  const upload = path.join(dir, "photo.png");
  const uploadBackup = path.join(dir, "photo.backup.png");
  const uploadRestore = path.join(dir, "photo.restored.png");
  const db = new sqlite3.Database(source);
  let restoredDb;
  try {
    const run = promisify(db.run.bind(db));
    await run("PRAGMA journal_mode = WAL");
    await run("PRAGMA wal_autocheckpoint = 0");
    await run("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    await run("INSERT INTO actuals VALUES (1, 'synthetic-user', '2026-01-01', '{\"ride\":{}}')");
    await saveFtp(db, "synthetic-user", 250, 225);
    fs.writeFileSync(upload, "synthetic-photo");
    expect(fs.existsSync(`${source}-wal`)).toBe(true);

    await snapshot(db, backup);
    fs.copyFileSync(upload, uploadBackup);
    await run("INSERT INTO actuals VALUES (2, 'synthetic-user', '2026-01-02', '{}')");
    fs.writeFileSync(upload, "changed-after-backup");
    fs.copyFileSync(backup, restored);
    fs.copyFileSync(uploadBackup, uploadRestore);

    restoredDb = new sqlite3.Database(restored, sqlite3.OPEN_READONLY);
    const all = promisify(restoredDb.all.bind(restoredDb));
    expect(await all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await all("SELECT id, user_id FROM actuals")).toEqual([{ id: 1, user_id: "synthetic-user" }]);
    expect(await all("SELECT reference_ftp, working_ftp FROM planner_ftp")).toEqual([
      { reference_ftp: 250, working_ftp: 225 },
    ]);
    expect(fs.readFileSync(uploadRestore, "utf8")).toBe("synthetic-photo");
  } finally {
    if (restoredDb) await promisify(restoredDb.close.bind(restoredDb))();
    await promisify(db.close.bind(db))();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

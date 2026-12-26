const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { saveFtp, saveWorkout, getWorkout } = require("../services/plannerStore");
const sessions = require("../services/sessionV2Store");
const registry = require("../services/exerciseRegistry");
const identity = require("../services/identityStore");
const integrations = require("../services/integrationConfigStore");
const { run } = require("../services/dailyPlanStore");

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

test("restores v2 identities, idempotency and legacy write guards from a WAL backup", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-v2-restore-"));
  const source = path.join(dir, "source.db");
  const backup = path.join(dir, "backup.db");
  const restored = path.join(dir, "restored.db");
  const db = new sqlite3.Database(source);
  let restoredDb;
  const day = "2090-01-02";
  const plan = { version: "DAY_PLAN v2", date: day, status: "planned",
    sessions: [{ session_id: "plan", sport: "strength", exercises: [] }] };
  const activity = { session_id: "actual", sport: "strength", planned_session_id: "plan", sets: [],
    provider_activity: { provider: "intervals", account_id: "account", external_id: "event" } };
  try {
    const run = promisify(db.run.bind(db));
    await run("PRAGMA journal_mode = WAL");
    await run("PRAGMA wal_autocheckpoint = 0");
    await run("CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    await sessions.initialize(db);
    await sessions.save(db, "user", "plan", plan, 0);
    const imported = await sessions.importActivity(db, "user", day, activity);
    await snapshot(db, backup);
    await sessions.save(db, "user", "actual", { ...imported.day, notes: "after backup" }, imported.revision);
    fs.copyFileSync(backup, restored);

    restoredDb = new sqlite3.Database(restored);
    const restoredRun = promisify(restoredDb.run.bind(restoredDb));
    const restoredAll = promisify(restoredDb.all.bind(restoredDb));
    expect(await restoredAll("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await restoredAll("SELECT default_format FROM session_installation_policy WHERE id = 1"))
      .toEqual([{ default_format: "v2" }]);
    expect((await sessions.get(restoredDb, "user", "actual", day)).day).toEqual(imported.day);
    expect((await sessions.importActivity(restoredDb, "user", day, activity)).imported).toBe(false);
    await expect(restoredRun("INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["user", day, "{}"]))
      .rejects.toThrow("SESSION_V2_UPGRADE_REQUIRED");
    const legacy = "2090-01-03";
    await restoredRun("INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["user", legacy, "{}"]);
    await restoredRun("INSERT INTO daily_plans(user_id,date,data) VALUES(?,?,?)", ["user", legacy, "{}"]);
    await restoredRun("UPDATE session_v2_legacy_write_gate SET blocked = 1 WHERE id = 1");
    for (const sql of [
      "UPDATE actuals SET data = '{}' WHERE user_id = 'user'",
      "DELETE FROM actuals WHERE user_id = 'user'",
      "INSERT INTO actuals(user_id,date,data) VALUES('user','2090-01-04','{}')",
      "UPDATE daily_plans SET data = '{}' WHERE user_id = 'user'",
      "DELETE FROM daily_plans WHERE user_id = 'user'",
      "INSERT INTO daily_plans(user_id,date,data) VALUES('user','2090-01-04','{}')",
    ]) await expect(restoredRun(sql)).rejects.toThrow("SESSION_V2_LEGACY_WRITES_BLOCKED");
    await expect(sessions.save(restoredDb, "user", "plan", { ...plan, sessions: [] }, 1))
      .rejects.toMatchObject({ status: 409 });
  } finally {
    if (restoredDb) await promisify(restoredDb.close.bind(restoredDb))();
    await promisify(db.close.bind(db))();
    for (const file of [source, `${source}-wal`, `${source}-shm`, backup, restored, `${restored}-wal`, `${restored}-shm`]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
  }
});

test("restores coordinated v2 records, identities, encrypted credentials and uploads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-complete-restore-"));
  const source = path.join(dir, "source.db");
  const backup = path.join(dir, "backup.db");
  const restored = path.join(dir, "restored.db");
  const upload = path.join(dir, "photo.png");
  const savedUpload = path.join(dir, "photo.backup.png");
  const restoredUpload = path.join(dir, "photo.restored.png");
  const db = new sqlite3.Database(source);
  const key = Buffer.alloc(32, 7);
  const date = "2090-02-01";
  let restoredDb;
  try {
    await run(db, "PRAGMA journal_mode = WAL");
    await run(db, "PRAGMA wal_autocheckpoint = 0");
    await run(db, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(db, "CREATE TABLE photos (user_id TEXT NOT NULL, path TEXT NOT NULL)");
    await sessions.initialize(db);
    await registry.initialize(db);
    await identity.ensureIdentitySchema(db);
    await integrations.ensureIntegrationSchema(db);
    await run(db, "INSERT INTO users (user_id) VALUES (?)", ["one"]);
    await run(db, "INSERT INTO external_identities (issuer, subject, user_id) VALUES (?, ?, ?)",
      ["https://synthetic.example", "subject", "one"]);
    await run(db, "INSERT INTO user_integrations (user_id, provider, athlete_id, encrypted_api_key) VALUES (?, ?, ?, ?)",
      ["one", "intervals.icu", "athlete", integrations.encryptApiKey("test-key", "one", key)]);
    await run(db, "INSERT INTO photos (user_id, path) VALUES (?, ?)", ["one", "photo.png"]);
    fs.writeFileSync(upload, "synthetic-image");
    const personal = await registry.createPersonal(db, "one", { name: "Synthetic movement" });
    await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
    const plan = { version: "DAY_PLAN v2", date, status: "planned", sessions: [
      { session_id: "strength", sport: "strength", exercises: [] },
      { session_id: "ride", sport: "cycling", exercises: [] },
    ] };
    const saved = await sessions.save(db, "one", "plan", plan, 0);
    const linked = await sessions.setWorkoutLink(db, "one", date, "ride", { workout_id: "wk" }, saved.revision);
    const activity = { session_id: "actual", sport: "strength", planned_session_id: "strength",
      provider_activity: { provider: "intervals", account_id: "athlete", external_id: "event" },
      sets: [{ set_id: "set", recorded_name: "Synthetic movement", personal_exercise_id: personal.id }] };
    await sessions.importActivity(db, "one", date, activity);
    const operation = await sessions.beginWorkoutSync(db, "one", date, "ride", linked.revision, "athlete", "WORKOUT");
    await sessions.markWorkoutSyncSending(db, "one", "ride", operation.operation_id);
    await sessions.markWorkoutSyncUncertain(db, "one", "ride", operation.operation_id);
    const legacy = JSON.stringify({ notes: "Synthetic comment", gym: { done: true, sets: [
      { exercise: "Synthetic movement", reps: 5, load: 40 },
    ] } });
    await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["one", "2090-01-31", legacy]);
    await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["two", "2090-01-31", '{"sleep_h":8}']);

    await snapshot(db, backup);
    fs.copyFileSync(upload, savedUpload);
    await run(db, "DELETE FROM external_identities WHERE user_id = ?", ["one"]);
    fs.writeFileSync(upload, "after-snapshot");
    fs.copyFileSync(backup, restored);
    fs.copyFileSync(savedUpload, restoredUpload);
    restoredDb = new sqlite3.Database(restored);
    const all = promisify(restoredDb.all.bind(restoredDb));
    expect(await all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await identity.findUserByIdentity(restoredDb, "https://synthetic.example", "subject"))
      .toEqual({ userId: "one" });
    const [credential] = await all("SELECT encrypted_api_key FROM user_integrations WHERE user_id = 'one'");
    expect(integrations.decryptApiKey(credential.encrypted_api_key, "one", key)).toBe("test-key");
    expect(() => integrations.decryptApiKey(credential.encrypted_api_key, "one", Buffer.alloc(32, 8))).toThrow();
    expect((await registry.listPersonal(restoredDb, "one"))[0].id).toBe(personal.id);
    expect(await all("SELECT data FROM actuals WHERE user_id = ? AND date = ?", ["one", "2090-01-31"]))
      .toEqual([{ data: legacy }]);
    expect(await all("SELECT data FROM actuals WHERE user_id = ? AND date = ?", ["two", "2090-01-31"]))
      .toEqual([{ data: '{"sleep_h":8}' }]);
    expect((await sessions.importActivity(restoredDb, "one", date, activity)).imported).toBe(false);
    expect((await sessions.get(restoredDb, "one", "plan", date)).day).toEqual(linked.day);
    expect((await getWorkout(restoredDb, "one", "wk")).xml).toBe("<workout/>");
    expect(await sessions.workoutSyncStatus(restoredDb, "one", "ride"))
      .toMatchObject({ operation_id: operation.operation_id, state: "uncertain", athlete_id: "athlete" });
    await expect(sessions.save(restoredDb, "one", "plan", linked.day, linked.revision))
      .rejects.toMatchObject({ status: 409 });
    expect(await all("SELECT user_id, path FROM photos")).toEqual([{ user_id: "one", path: "photo.png" }]);
    expect(fs.readFileSync(restoredUpload, "utf8")).toBe("synthetic-image");
  } finally {
    if (restoredDb) await promisify(restoredDb.close.bind(restoredDb))();
    await promisify(db.close.bind(db))();
    for (const file of [source, `${source}-wal`, `${source}-shm`, backup, restored, `${restored}-wal`,
      `${restored}-shm`, upload, savedUpload, restoredUpload]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
  }
});

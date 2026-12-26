const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { run } = require("../services/dailyPlanStore");
const sessions = require("../services/sessionV2Store");
const identity = require("../services/identityStore");
const integrations = require("../services/integrationConfigStore");
const { saveWorkout, getWorkout } = require("../services/plannerStore");

function snapshot(db, destination) {
  return new Promise((resolve, reject) => {
    const backup = db.backup(destination, (error) => {
      if (error) return reject(error);
      backup.step(-1, (stepError, completed) => backup.finish((finishError) => {
        if (stepError || finishError) reject(stepError || finishError);
        else if (!completed) reject(new Error("SQLite backup did not complete."));
        else resolve();
      }));
    });
  });
}

test("rehearses a coordinated synthetic MetricCore and MCP recovery point", async () => {
  if (!process.env.MCP_REPO) throw new Error("MCP_REPO must point to a built Zwift-MCP checkout.");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-mcp-recovery-"));
  const source = path.join(dir, "metriccore-source.sqlite");
  const backup = path.join(dir, "metriccore-backup.sqlite");
  const restored = path.join(dir, "metriccore-restored.sqlite");
  const upload = path.join(dir, "photo.png");
  const savedUpload = path.join(dir, "photo.backup.png");
  const restoredUpload = path.join(dir, "photo.restored.png");
  const db = new sqlite3.Database(source);
  const key = Buffer.alloc(32, 7);
  const day = "2090-02-01";
  let recovered;
  try {
    await run(db, "PRAGMA journal_mode = WAL");
    await run(db, "PRAGMA wal_autocheckpoint = 0");
    await run(db, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(db, "CREATE TABLE photos (user_id TEXT NOT NULL, path TEXT NOT NULL)");
    await sessions.initialize(db);
    await identity.ensureIdentitySchema(db);
    await integrations.ensureIntegrationSchema(db);
    await run(db, "INSERT INTO users(user_id) VALUES (?)", ["metric-user"]);
    await run(db, "INSERT INTO external_identities(issuer,subject,user_id) VALUES (?,?,?)",
      ["https://synthetic.example", "subject", "metric-user"]);
    await run(db, "INSERT INTO user_integrations(user_id,provider,athlete_id,encrypted_api_key) VALUES (?,?,?,?)",
      ["metric-user", "intervals.icu", "athlete", integrations.encryptApiKey("test-key", "metric-user", key)]);
    await run(db, "INSERT INTO photos(user_id,path) VALUES (?,?)", ["metric-user", "photo.png"]);
    fs.writeFileSync(upload, "synthetic-photo");
    await saveWorkout(db, "metric-user", "workout", { name: "Synthetic ride" }, "<workout/>");
    const plan = { version: "DAY_PLAN v2", date: day, status: "planned",
      sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
    const saved = await sessions.save(db, "metric-user", "plan", plan, 0);
    const linked = await sessions.setWorkoutLink(db, "metric-user", day, "ride", { workout_id: "workout" }, saved.revision);
    const activity = { session_id: "actual", sport: "cycling", sets: [],
      provider_activity: { provider: "intervals", account_id: "athlete", external_id: "event" } };
    await sessions.importActivity(db, "metric-user", day, activity);
    const operation = await sessions.beginWorkoutSync(db, "metric-user", day, "ride", linked.revision, "athlete", "WORKOUT");
    await sessions.markWorkoutSyncSending(db, "metric-user", "ride", operation.operation_id);
    await sessions.markWorkoutSyncUncertain(db, "metric-user", "ride", operation.operation_id);

    await snapshot(db, backup);
    fs.copyFileSync(upload, savedUpload);
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(__dirname, "mcp-backup-restore-client.mjs")], {
      env: { MCP_REPO: process.env.MCP_REPO, RECOVERY_DIR: dir }, timeout: 15000,
    });
    expect(stdout.trim()).toBe("mcp recovery passed");
    await run(db, "DELETE FROM external_identities WHERE user_id = ?", ["metric-user"]);
    fs.writeFileSync(upload, "after-snapshot");
    fs.copyFileSync(backup, restored);
    fs.copyFileSync(savedUpload, restoredUpload);
    recovered = new sqlite3.Database(restored);
    const all = promisify(recovered.all.bind(recovered));
    expect(await all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await identity.findUserByIdentity(recovered, "https://synthetic.example", "subject"))
      .toEqual({ userId: "metric-user" });
    const [credential] = await all("SELECT encrypted_api_key FROM user_integrations WHERE user_id = 'metric-user'");
    expect(integrations.decryptApiKey(credential.encrypted_api_key, "metric-user", key)).toBe("test-key");
    expect((await sessions.importActivity(recovered, "metric-user", day, activity)).imported).toBe(false);
    expect((await sessions.get(recovered, "metric-user", "plan", day)).day).toEqual(linked.day);
    expect((await getWorkout(recovered, "metric-user", "workout")).xml).toBe("<workout/>");
    expect(await sessions.workoutSyncStatus(recovered, "metric-user", "ride"))
      .toMatchObject({ operation_id: operation.operation_id, state: "uncertain" });
    await expect(sessions.save(recovered, "metric-user", "plan", linked.day, linked.revision))
      .rejects.toMatchObject({ status: 409 });
    expect(await all("SELECT user_id,path FROM photos")).toEqual([{ user_id: "metric-user", path: "photo.png" }]);
    expect(fs.readFileSync(restoredUpload, "utf8")).toBe("synthetic-photo");
  } finally {
    if (recovered) await promisify(recovered.close.bind(recovered))();
    await promisify(db.close.bind(db))();
    for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
    fs.rmdirSync(dir);
  }
}, 30000);

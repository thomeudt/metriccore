const sqlite3 = require("sqlite3");
const { planRules, validateChanged } = require("./domainValidation");

const queues = new WeakMap();

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function (error) {
    if (error) reject(error);
    else resolve(this);
  }));
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params,
    (error, rows) => error ? reject(error) : resolve(rows)));
}

async function transaction(db, work, mode = "IMMEDIATE") {
  if (!["IMMEDIATE", "DEFERRED"].includes(mode)) throw new TypeError("Invalid transaction mode.");
  const file = db.filename && db.filename !== ":memory:" ? db.filename : null;
  const previous = queues.get(db) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    if (file) await all(db, "PRAGMA user_version");
    const connection = file ? await new Promise((resolve, reject) => {
      const instance = new sqlite3.Database(file, sqlite3.OPEN_READWRITE,
        (error) => error ? reject(error) : resolve(instance));
    }) : db;
    connection.configure("busyTimeout", 5000);
    let active = false;
    try {
      await run(connection, `BEGIN ${mode}`);
      active = true;
      const result = await work(connection);
      await run(connection, "COMMIT");
      active = false;
      return result;
    } catch (error) {
      if (active) {
        try { await run(connection, "ROLLBACK"); }
        catch (rollbackError) { console.error("[DAILY PLANS] Rollback failed:", rollbackError.message); }
      }
      throw error;
    } finally {
      if (file) await new Promise((resolve, reject) => connection.close(
        (error) => error ? reject(error) : resolve()));
    }
  });
  queues.set(db, current.catch(() => {}));
  return current;
}

function initialize(db) {
  return transaction(db, async (conn) => {
    await run(conn, `CREATE TABLE IF NOT EXISTS daily_plans (
      user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (user_id, date)
    )`);
    const columns = await all(conn, "PRAGMA table_info(daily_plans)");
    if (!columns.some((column) => column.name === "revision")) {
      await run(conn, "ALTER TABLE daily_plans ADD COLUMN revision INTEGER NOT NULL DEFAULT 1");
    }
    await run(conn, "CREATE TABLE IF NOT EXISTS daily_plan_revision_counter (id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL)");
    await run(conn, "INSERT OR IGNORE INTO daily_plan_revision_counter (id, value) SELECT 1, COALESCE(MAX(revision), 0) FROM daily_plans");
    await run(conn, "UPDATE daily_plan_revision_counter SET value = MAX(value, (SELECT COALESCE(MAX(revision), 0) FROM daily_plans)) WHERE id = 1");
  });
}

async function nextRevision(db) {
  await run(db, "UPDATE daily_plan_revision_counter SET value = value + 1 WHERE id = 1");
  const [row] = await all(db, "SELECT value FROM daily_plan_revision_counter WHERE id = 1");
  return row.value;
}

function conflict(message) {
  const error = new Error(message);
  error.status = 409;
  return error;
}

async function assertLegacyWritable(db, userId, dates) {
  const [table] = await all(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
  if (!table) return;
  const placeholders = dates.map(() => "?").join(", ");
  const rows = await all(db, `SELECT 1 FROM session_v2_days
    WHERE user_id = ? AND kind = 'plan' AND date IN (${placeholders}) LIMIT 1`, [userId, ...dates]);
  if (rows.length) {
    const error = conflict("Session v2 data exists; upgrade is required.");
    error.code = "SESSION_V2_UPGRADE_REQUIRED";
    throw error;
  }
}

async function rowFor(db, userId, date) {
  return (await all(db, "SELECT data, revision FROM daily_plans WHERE user_id = ? AND date = ?", [userId, date]))[0];
}

function checkRevision(row, expected) {
  if (expected !== undefined && (row?.revision ?? 0) !== expected) {
    throw conflict("Daily plan changed; reload it before saving.");
  }
}

async function save(db, userId, plan, expected) {
  return transaction(db, async (conn) => {
    await assertLegacyWritable(conn, userId, [plan.date]);
    const row = await rowFor(conn, userId, plan.date);
    checkRevision(row, expected);
    validateChanged(plan, row ? JSON.parse(row.data) : undefined, planRules);
    const revision = await nextRevision(conn);
    await run(conn, `INSERT INTO daily_plans (user_id, date, data, revision) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, date) DO UPDATE SET data = excluded.data, revision = excluded.revision`,
    [userId, plan.date, JSON.stringify(plan), revision]);
    return revision;
  });
}

async function remove(db, userId, date, expected) {
  return transaction(db, async (conn) => {
    await assertLegacyWritable(conn, userId, [date]);
    const row = await rowFor(conn, userId, date);
    checkRevision(row, expected);
    if (!row) return false;
    await run(conn, "DELETE FROM daily_plans WHERE user_id = ? AND date = ?", [userId, date]);
    return true;
  });
}

async function move(db, userId, date, destination, expected, targetExpected, swap) {
  return transaction(db, async (conn) => {
    await assertLegacyWritable(conn, userId, [date, destination]);
    const source = await rowFor(conn, userId, date);
    const target = await rowFor(conn, userId, destination);
    checkRevision(source, expected);
    checkRevision(target, targetExpected);
    if (!source) {
      const error = new Error("Daily plan not found");
      error.status = 404;
      throw error;
    }
    if (target && !swap) throw conflict("A plan already exists on the destination date.");
    if (swap && !target) throw conflict("The destination plan no longer exists.");
    const sourcePlan = { ...JSON.parse(source.data), date: destination, status: "updated" };
    const targetPlan = target ? { ...JSON.parse(target.data), date, status: "updated" } : null;
    await run(conn, "DELETE FROM daily_plans WHERE user_id = ? AND date IN (?, ?)", [userId, date, destination]);
    const revision = await nextRevision(conn);
    await run(conn, "INSERT INTO daily_plans (user_id, date, data, revision) VALUES (?, ?, ?, ?)",
      [userId, destination, JSON.stringify(sourcePlan), revision]);
    let swappedRevision = null;
    if (targetPlan) {
      swappedRevision = await nextRevision(conn);
      await run(conn, "INSERT INTO daily_plans (user_id, date, data, revision) VALUES (?, ?, ?, ?)",
        [userId, date, JSON.stringify(targetPlan), swappedRevision]);
    }
    return { plan: sourcePlan, revision, swappedPlan: targetPlan, swappedRevision };
  });
}

module.exports = { all, run, transaction, initialize, save, remove, move };

const { isDeepStrictEqual } = require("node:util");
const { transaction } = require("./dailyPlanStore");
const { validateSessionDay } = require("../schemas/sessionV2");
const { assertNoExternalWrite, assertNoPendingWorkoutSync } = require("./sessionExternalGuard");

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) =>
    error ? reject(error) : resolve(row)));
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) =>
    error ? reject(error) : resolve(rows)));
}

async function linkedWorkouts(db, userId) {
  const [table] = await all(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
  if (!table) return [];
  const rows = await all(db, "SELECT data FROM session_v2_days WHERE user_id = ? AND kind = 'plan'", [userId]);
  const links = [];
  for (const row of rows) {
    let day;
    try {
      day = JSON.parse(row.data);
    } catch {
      const error = new Error("Stored session data is incompatible; planner data was not changed.");
      error.status = 409;
      throw error;
    }
    if (!validateSessionDay("plan", day)) {
      const error = new Error("Stored session data is incompatible; planner data was not changed.");
      error.status = 409;
      throw error;
    }
    for (const session of day.sessions) if (session.workout_link) links.push(session.workout_link);
  }
  return links;
}

function linkedConflict() {
  const error = new Error("A planned session references this workout or event; update the link explicitly first.");
  error.status = 409;
  return error;
}

async function ensurePlannerSchema(db) {
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE IF NOT EXISTS planner_ftp (
      user_id TEXT PRIMARY KEY NOT NULL,
      reference_ftp REAL,
      working_ftp REAL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS planner_workouts (
      user_id TEXT NOT NULL,
      workout_id TEXT NOT NULL,
      original_json TEXT NOT NULL,
      xml TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, workout_id)
    );
    CREATE TABLE IF NOT EXISTS planner_scheduled_workouts (
      user_id TEXT NOT NULL,
      uid TEXT NOT NULL,
      date TEXT NOT NULL,
      workout_id TEXT NOT NULL,
      event_id INTEGER NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, uid)
    );
    CREATE INDEX IF NOT EXISTS planner_scheduled_workouts_date_idx
      ON planner_scheduled_workouts(user_id, date);
    CREATE INDEX IF NOT EXISTS planner_scheduled_workouts_event_idx
      ON planner_scheduled_workouts(user_id, event_id);
  `, (error) => error ? reject(error) : resolve()));
}

async function getFtp(db, userId) {
  await ensurePlannerSchema(db);
  const row = await get(db,
    "SELECT reference_ftp AS reference_ftp, working_ftp AS working_ftp FROM planner_ftp WHERE user_id = ?",
    [userId]);
  return row || { reference_ftp: null, working_ftp: null };
}

async function saveFtp(db, userId, referenceFtp, workingFtp) {
  await ensurePlannerSchema(db);
  await run(db, `
    INSERT INTO planner_ftp (user_id, reference_ftp, working_ftp, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET
      reference_ftp = excluded.reference_ftp,
      working_ftp = excluded.working_ftp,
      updated_at = datetime('now')
  `, [userId, referenceFtp, workingFtp]);
  return { reference_ftp: referenceFtp, working_ftp: workingFtp };
}

async function saveWorkout(db, userId, workoutId, original, xml) {
  await ensurePlannerSchema(db);
  return transaction(db, async (conn) => {
    const previous = await get(conn, `SELECT original_json, xml FROM planner_workouts
      WHERE user_id = ? AND workout_id = ?`, [userId, workoutId]);
    if (previous && (await linkedWorkouts(conn, userId)).some((link) => link.workout_id === workoutId) &&
        (previous.xml !== xml || !isDeepStrictEqual(JSON.parse(previous.original_json), original))) {
      throw linkedConflict();
    }
    await run(conn, `
    INSERT INTO planner_workouts (user_id, workout_id, original_json, xml, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, workout_id) DO UPDATE SET
      original_json = excluded.original_json,
      xml = excluded.xml,
      updated_at = datetime('now')
    `, [userId, workoutId, JSON.stringify(original), xml]);
    return { workout_id: workoutId };
  });
}

async function getWorkout(db, userId, workoutId) {
  await ensurePlannerSchema(db);
  const row = await get(db, `
    SELECT workout_id, original_json, xml
    FROM planner_workouts WHERE user_id = ? AND workout_id = ?
  `, [userId, workoutId]);
  if (!row) return null;
  return { workout_id: row.workout_id, original: JSON.parse(row.original_json), xml: row.xml };
}

async function listScheduledWorkouts(db, userId, from, to) {
  await ensurePlannerSchema(db);
  return all(db, `
    SELECT uid, date, workout_id, event_id
    FROM planner_scheduled_workouts
    WHERE user_id = ? AND date >= ? AND date <= ?
    ORDER BY date, uid
  `, [userId, from, to]);
}

async function saveScheduledWorkout(db, userId, { uid, date, workout_id: workoutId, event_id: eventId }) {
  await ensurePlannerSchema(db);
  return transaction(db, async (conn) => {
    await assertNoExternalWrite(conn, userId, uid, eventId);
    await assertNoPendingWorkoutSync(conn, userId, uid, eventId);
    const previous = await get(conn, `SELECT date, workout_id, event_id FROM planner_scheduled_workouts
      WHERE user_id = ? AND uid = ?`, [userId, uid]);
    if (previous) {
      await assertNoExternalWrite(conn, userId, uid, previous.event_id);
      await assertNoPendingWorkoutSync(conn, userId, uid, previous.event_id);
    }
    const links = await linkedWorkouts(conn, userId);
    if (links.some((link) => link.provider === "intervals" &&
        ((link.uid === uid && (!previous || previous.date !== date || previous.workout_id !== workoutId ||
          previous.event_id !== eventId)) || (link.event_id === eventId && link.uid !== uid)))) {
      throw linkedConflict();
    }
    await run(conn, `
    INSERT INTO planner_scheduled_workouts (user_id, uid, date, workout_id, event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, uid) DO UPDATE SET
      date = excluded.date,
      workout_id = excluded.workout_id,
      event_id = excluded.event_id,
      updated_at = datetime('now')
    `, [userId, uid, date, workoutId, eventId]);
  });
}

async function deleteScheduledWorkout(db, userId, eventId) {
  await ensurePlannerSchema(db);
  return transaction(db, async (conn) => {
    await assertNoExternalWrite(conn, userId, null, eventId);
    await assertNoPendingWorkoutSync(conn, userId, null, eventId);
    const existing = await all(conn, `SELECT uid FROM planner_scheduled_workouts
      WHERE user_id = ? AND event_id = ?`, [userId, eventId]);
    for (const { uid } of existing) {
      await assertNoExternalWrite(conn, userId, uid, eventId);
      await assertNoPendingWorkoutSync(conn, userId, uid, eventId);
    }
    if ((await linkedWorkouts(conn, userId)).some((link) =>
      link.provider === "intervals" && link.event_id === eventId)) throw linkedConflict();
    await run(conn, "DELETE FROM planner_scheduled_workouts WHERE user_id = ? AND event_id = ?", [userId, eventId]);
  });
}

module.exports = {
  deleteScheduledWorkout,
  ensurePlannerSchema,
  getFtp,
  getWorkout,
  listScheduledWorkouts,
  saveFtp,
  saveScheduledWorkout,
  saveWorkout,
};

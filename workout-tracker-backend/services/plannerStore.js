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
  await run(db, `
    INSERT INTO planner_workouts (user_id, workout_id, original_json, xml, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, workout_id) DO UPDATE SET
      original_json = excluded.original_json,
      xml = excluded.xml,
      updated_at = datetime('now')
  `, [userId, workoutId, JSON.stringify(original), xml]);
  return { workout_id: workoutId };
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
  await run(db, `
    INSERT INTO planner_scheduled_workouts (user_id, uid, date, workout_id, event_id, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, uid) DO UPDATE SET
      date = excluded.date,
      workout_id = excluded.workout_id,
      event_id = excluded.event_id,
      updated_at = datetime('now')
  `, [userId, uid, date, workoutId, eventId]);
}

async function deleteScheduledWorkout(db, userId, eventId) {
  await ensurePlannerSchema(db);
  await run(db, "DELETE FROM planner_scheduled_workouts WHERE user_id = ? AND event_id = ?", [userId, eventId]);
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

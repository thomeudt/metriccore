// database.js
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./database.db');

db.serialize(() => {
  console.log('Erstelle Tabelle "actuals", falls sie nicht existiert...');
  db.run(
    `
    CREATE TABLE IF NOT EXISTS actuals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      data TEXT NOT NULL,
      user_id TEXT NOT NULL
    )
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "actuals" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.serialize(() => {
  console.log('Erstelle Tabelle "weekly_summary", falls sie nicht existiert...');
  db.run(
    `
    CREATE TABLE weekly_summary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    week_start TEXT NOT NULL, -- YYYY-MM-DD (Montag)
    week_end TEXT NOT NULL,   -- YYYY-MM-DD (Sonntag)
    gym_sessions INTEGER,
    gym_volume_kg INTEGER,
    rides_count INTEGER,
    rides_duration_min INTEGER,
    z2_duration_min INTEGER,
    hiit_duration_min INTEGER,
    avg_weight_kg REAL,
    avg_sleep_h REAL,
    avg_stress TEXT,          -- "gruen/gelb/rot" oder Score
    notes TEXT                -- short text "viel Arbeit, Knie 3/10"
  );
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "weekly_summary" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.serialize(() => {
  console.log('Erstelle Tabelle "coach_phase", falls sie nicht existiert...');
  db.run(
    `
    CREATE TABLE coach_phase (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      phase_name TEXT NOT NULL,      -- "Phase 1: Recomp Base"
      start_date TEXT NOT NULL,
      end_date TEXT,
      target_weight_kg REAL,
      notes TEXT                     -- kurzer Summary-Text
    );
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "coach_phase" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.serialize(() => {
  console.log('Erstelle Tabelle "user_settings", falls sie nicht existiert...');

  db.run(`
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      plan_id TEXT,
      created_at TEXT,
      updated_at TEXT
    )
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "user_settings" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.serialize(() => {
  console.log('Erstelle Tabelle "measurements", falls sie nicht existiert...');

  db.run(`
    CREATE TABLE IF NOT EXISTS measurements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL, -- YYYY-MM-DD
      weight_kg REAL,
      shoulders_cm REAL,
      waist_narrow_cm REAL,
      navel_cm REAL,
      arm_l_unflexed_cm REAL,
      arm_r_unflexed_cm REAL,
      arm_l_flexed_cm REAL,
      arm_r_flexed_cm REAL,
      quad_l_15_cm REAL,
      quad_r_15_cm REAL,
      quad_l_50_cm REAL,
      quad_r_50_cm REAL,
      calf_l_cm REAL,
      calf_r_cm REAL,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, date)
    )
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "measurements" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.serialize(() => {
  console.log('Erstelle Tabelle "photos", falls sie nicht existiert...');

  db.run(`
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      date TEXT NOT NULL, -- YYYY-MM-DD
      kind TEXT NOT NULL, -- front|side|back|lat
      path TEXT NOT NULL, -- stored file path (server relative)
      mime TEXT,
      width INTEGER,
      height INTEGER,
      redacted INTEGER NOT NULL DEFAULT 1, -- 1 = face blurred / safe-to-send
      original_sha256 TEXT, -- optional
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, date, kind)
    )
  `,
    (err) => {
      if (err) {
        return console.error(err.message);
      }
      console.log('Tabelle "photos" wurde erfolgreich erstellt/geladen.');
    }
  );
});

db.close();

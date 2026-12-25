// migrate_add_user_id.js
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./database.db');

db.serialize(() => {
  console.log('Pruefe, ob Spalte "user_id" bereits existiert...');

  db.all("PRAGMA table_info(actuals);", [], (err, rows) => {
    if (err) {
      console.error("Fehler beim Lesen des Tabellen-Schemas:", err.message);
      db.close();
      return;
    }

    const hasUserId = rows.some((col) => col.name === "user_id");
    if (hasUserId) {
      console.log('Spalte "user_id" existiert bereits. Keine Migration noetig.');
      db.close();
      return;
    }

    const legacyUserId = process.env.LEGACY_USER_ID;
    if (!legacyUserId || !legacyUserId.trim()) {
      console.error("LEGACY_USER_ID muss ausdruecklich fuer die bestehenden Daten gesetzt werden.");
      process.exitCode = 1;
      db.close();
      return;
    }

    console.log('Fuege Spalte "user_id" hinzu...');
    db.run(
      `ALTER TABLE actuals ADD COLUMN user_id TEXT NOT NULL DEFAULT '${legacyUserId.replace(/'/g, "''")}';`,
      (alterErr) => {
        if (alterErr) {
          console.error("Fehler beim ALTER TABLE:", alterErr.message);
          process.exitCode = 1;
        } else {
          console.log('Spalte "user_id" wurde mit der angegebenen Kennung hinzugefuegt.');
        }
        db.close();
      }
    );
  });
});

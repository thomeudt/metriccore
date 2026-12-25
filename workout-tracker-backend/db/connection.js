// db/connection.js
const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const dbFile = path.join(__dirname, "..", "db", "database.db");

const db = new sqlite3.Database(dbFile, (err) => {
  if (err) {
    console.error("Fehler beim Verbinden mit der Datenbank:", err.message);
  } else {
    console.log("SQLite verbunden:", dbFile);
  }
});

module.exports = db;

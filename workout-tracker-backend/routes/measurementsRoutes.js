// routes/measurementsRoutes.js
const express = require("express");
const { requireUser } = require("../config/auth.js");
const { validDate } = require("../services/isoDate");
const { measurementFields, measurementRules, validateChanged } = require("../services/domainValidation");
const createRateLimiter = require("../services/rateLimiter");

module.exports = function createMeasurementsRouter(db) {
  const router = express.Router();
  router.use("/api/measurements", createRateLimiter({ limit: 120 }));

  router.get("/api/measurements", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { userId } = user;

    // If date is provided, return single measurement
    const date = req.query.date;
    if (date) {
    return db.get(
        `SELECT * FROM measurements WHERE user_id = ? AND date = ?`,
        [userId, date],
        (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        return res.json({ item: row || null });
        }
    );
    }

    // Otherwise, return list of measurements with pagination
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    db.all(
      `SELECT * FROM measurements
       WHERE user_id = ?
       ORDER BY date DESC
       LIMIT ? OFFSET ?`,
      [userId, limit, offset],
      (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ items: rows || [] });
      }
    );
  });

  router.post("/api/measurements", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { userId } = user;

    const m = req.body || {};
    if (typeof m.date !== "string" || !m.date)
      return res.status(400).json({ error: "date is required (YYYY-MM-DD)" });

    const fields = [...measurementFields, "notes"];

    const cols = fields.map(f => f).join(",");
    const placeholders = fields.map(() => "?").join(",");
    const updates = fields.map(f => `${f}=excluded.${f}`).join(",");

    const values = fields.map(f => (m[f] === "" ? null : (m[f] ?? null)));
    let previous;
    try {
      previous = await new Promise((resolve, reject) =>
        db.get("SELECT * FROM measurements WHERE user_id = ? AND date = ?", [userId, m.date],
          (error, row) => error ? reject(error) : resolve(row)));
      const candidate = { date: m.date, ...Object.fromEntries(fields.map((f, index) => [f, values[index]])) };
      const legacyValues = validateChanged(candidate, previous, measurementRules, true);
      if (legacyValues) {
        const result = await new Promise((resolve, reject) => db.run(
          `UPDATE measurements SET ${fields.map(f => `${f}=?`).join(",")}, updated_at = datetime('now')
           WHERE id = ? AND user_id = ? AND date = ? AND ${fields.map(f => `${f} IS ?`).join(" AND ")}`,
          [...values, previous.id, userId, previous.date, ...fields.map(f => previous[f])],
          function (error) { error ? reject(error) : resolve(this); }));
        return result.changes ? res.json({ ok: true }) : res.status(409).json({ error: "Measurement changed; reload it before saving." });
      }
    } catch (error) {
      if (error.status === 400) return res.status(400).json({ error: error.message });
      console.error("Measurement validation failed:", error.message);
      return res.status(500).json({ error: "Measurement save failed." });
    }

    db.run(
      `INSERT INTO measurements (user_id, date, ${cols})
       VALUES (?, ?, ${placeholders})
       ON CONFLICT(user_id, date) DO UPDATE SET
         ${updates},
         updated_at = datetime('now')`,
      [userId, m.date, ...values],
      function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ ok: true });
      }
    );
  });

  router.delete("/api/measurements/:date", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!validDate(req.params.date)) return res.status(400).json({ error: "Invalid date" });
    db.run("DELETE FROM measurements WHERE user_id = ? AND date = ?", [user.userId, req.params.date],
      function (error) {
        if (error) return res.status(500).json({ error: error.message });
        if (!this.changes) return res.status(404).json({ error: "Measurement not found" });
        res.json({ ok: true });
      });
  });

  return router;
};

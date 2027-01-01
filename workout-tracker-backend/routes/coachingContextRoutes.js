const express = require("express");
const { requireUser } = require("../config/auth");
const { validDate } = require("../services/isoDate");
const { buildCoachingContext } = require("../services/coachingContext");

module.exports = function createCoachingContextRouter(db, now = () => new Date()) {
  const router = express.Router();
  router.get("/api/training/coaching-context", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    res.set("Cache-Control", "no-store");
    const { date, history_days: history, planning_days: planning, timezone } = req.query;
    if (Object.keys(req.query).some((key) => !["date", "history_days", "planning_days", "timezone"].includes(key)) ||
        !validDate(date) || date < "1900-01-01" || date > "9999-12-15" ||
        typeof history !== "string" || !/^[1-9]\d*$/.test(history) ||
        Number(history) > 90 || typeof planning !== "string" || !/^[1-9]\d*$/.test(planning) ||
        Number(planning) > 14 || (timezone !== undefined && typeof timezone !== "string")) {
      return res.status(400).json({ error: "Expected date, history_days (1-90), planning_days (1-14), and an optional IANA timezone." });
    }
    let today;
    try {
      today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(now());
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).json({ error: "Invalid IANA timezone." });
      throw error;
    }
    if (date > today) return res.status(400).json({ error: "Reference date cannot be in the future." });
    try {
      const includeHealth = user.authMethod === "oidc_access_token" &&
        Array.isArray(user.scopes) && user.scopes.includes("health:read");
      return res.json(await buildCoachingContext(
        db, user.userId, date, Number(history), Number(planning), date === today,
        includeHealth, typeof timezone === "string" ? timezone : "UTC",
      ));
    } catch (error) {
      if (error.status === 413) return res.status(413).json({ error: error.message });
      if (error.status === 409) return res.status(409).json({ error: error.message, code: error.code });
      console.error("[COACHING CONTEXT] Could not load context:", error.message);
      return res.status(500).json({ error: "Could not load coaching context." });
    }
  });
  return router;
};

const express = require("express");
const Ajv = require("ajv");
const { requireUser } = require("../config/auth");
const { dayPlanJsonSchema } = require("../schemas/dayPlanSchema");
const { validDate } = require("../services/isoDate");
const store = require("../services/dailyPlanStore");
const { withLegacySnapshot, asUpgradeError } = require("../services/legacyCompatibility");

const preservingSchema = JSON.parse(JSON.stringify(dayPlanJsonSchema.schema),
  (key, value) => key === "additionalProperties" && value === false ? true : value);
const validPlan = new Ajv({ ownProperties: true }).compile(preservingSchema);

function expectedRevision(req) {
  const header = req.get("If-Match");
  if (header === undefined) {
    const error = new Error("If-Match is required; reload the daily plan before writing");
    error.status = 428;
    throw error;
  }
  if (!/^(0|[1-9]\d*)$/.test(header) || !Number.isSafeInteger(Number(header))) {
    const error = new Error("If-Match must be a non-negative revision number");
    error.status = 400;
    throw error;
  }
  return Number(header);
}

module.exports = function createDailyPlanRouter(db, databaseReady = Promise.resolve(true)) {
  const router = express.Router();
  const ready = databaseReady.then((available) => available ? store.initialize(db).then(() => true) : false).catch((error) => {
    console.error("[DAILY PLANS] Migration failed:", error.message);
    return false;
  });

  router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const user = await requireUser(req, res);
    if (!user) return;
    if (!(await ready))
      return res.status(500).json({ error: "Plan storage unavailable" });
    res.locals.userId = user.userId;
    next();
  });

  router.param("date", (req, res, next, date) => {
    if (!validDate(date))
      return res.status(400).json({ error: "Invalid date" });
    next();
  });

  router.put("/:date", async (req, res) => {
    const wrapped = req.body && req.body.version !== "DAY_PLAN v1" && Object.hasOwn(req.body, "plan");
    if (wrapped && (Object.keys(req.body).some((key) => !["plan", "targetOperations"].includes(key)) ||
        !Object.hasOwn(req.body, "targetOperations"))) {
      return res.status(400).json({ error: "Expected plan and targetOperations" });
    }
    const plan = wrapped ? req.body.plan : req.body;
    if (!validPlan(plan) || plan.date !== req.params.date) {
      return res
        .status(400)
        .json({ error: "Expected DAY_PLAN v1 matching the requested date" });
    }
    const revision = await store.save(db, res.locals.userId, plan, expectedRevision(req),
      wrapped ? req.body.targetOperations : undefined);
    res.json({ plan, revision });
  });

  router.get("/:date", async (req, res) => {
    const [row] = await withLegacySnapshot(db, res.locals.userId, ["plan"], req.params.date, req.params.date,
      (conn) => store.all(conn, "SELECT data, revision FROM daily_plans WHERE user_id = ? AND date = ?",
        [res.locals.userId, req.params.date]));
    res.json({ plan: row ? JSON.parse(row.data) : null, revision: row?.revision ?? 0 });
  });

  router.delete("/:date", async (req, res) => {
    const result = await store.remove(db, res.locals.userId, req.params.date, expectedRevision(req));
    if (!result) return res.status(404).json({ error: "Daily plan not found" });
    res.json({ ok: true });
  });

  router.post("/:date/move", async (req, res) => {
    const { destination, swap, targetRevision } = req.body || {};
    const sourceRevision = expectedRevision(req);
    if (!validDate(destination) || destination === req.params.date ||
        typeof swap !== "boolean" ||
        !Number.isSafeInteger(targetRevision) || targetRevision < 0) {
      return res.status(400).json({ error: "Expected destination, swap, source and destination revisions" });
    }
    const result = await store.move(db, res.locals.userId, req.params.date,
      destination, sourceRevision, targetRevision, swap);
    res.json(result);
  });

  router.get("/", async (req, res) => {
    const { from, to } = req.query;
    if (
      !validDate(from) ||
      !validDate(to) ||
      from > to ||
      Date.parse(to) - Date.parse(from) >= 366 * 86400000
    ) {
      return res
        .status(400)
        .json({ error: "Expected an inclusive date range of 1–366 days" });
    }
    const rows = await withLegacySnapshot(db, res.locals.userId, ["plan"], from, to,
      (conn) => store.all(conn, "SELECT date, data, revision FROM daily_plans WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date",
        [res.locals.userId, from, to]));
    res.json({
      items: rows.map((row) => JSON.parse(row.data)),
      revisions: Object.fromEntries(rows.map((row) => [row.date, row.revision])),
    });
  });

  router.use((error, _req, res, _next) => {
    error = asUpgradeError(error);
    if ([400, 404, 409, 428, 503].includes(error.status)) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error("[DAILY PLANS] Request failed:", error.message);
    res.status(500).json({ error: "Daily plan request failed" });
  });
  return router;
};

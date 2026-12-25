const express = require("express");
const Ajv = require("ajv");
const { requireUser } = require("../config/auth");
const { dayPlanJsonSchema } = require("../schemas/dayPlanSchema");
const { validDate } = require("../services/isoDate");
const store = require("../services/dailyPlanStore");
const { withLegacySnapshot } = require("../services/legacyCompatibility");

const validPlan = new Ajv({ ownProperties: true }).compile(
  dayPlanJsonSchema.schema,
);

function combinesSetTypes(target) {
  const combinedTypes = [target.exercise, target.sets].some((text) =>
    /\btop\b/i.test(text) && /\bback[\s-]*offs?\b/i.test(text));
  const schemes = [...target.sets.matchAll(/\b\d+\s*[x×]\s*(\d+(?:\s*[-–]\s*\d+)?)/gi)]
    .map((match) => match[1].replace(/\s/g, "").replace("–", "-"));
  const restPause = /\brest[\s-]*pause\b/i.test(target.sets);
  return combinedTypes || (!restPause && new Set(schemes).size > 1);
}

function expectedRevision(req) {
  const header = req.get("If-Match");
  if (header === undefined) return undefined;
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
    const plan = req.body;
    if (!validPlan(plan) || plan.date !== req.params.date) {
      return res
        .status(400)
        .json({ error: "Expected DAY_PLAN v1 matching the requested date" });
    }
    if (plan.gym.targets.some(combinesSetTypes)) {
      return res.status(400).json({
        error: "Each gym.targets entry must describe one set type. Split top and backoff sets or different set schemes into separate entries.",
      });
    }
    const revision = await store.save(db, res.locals.userId, plan, expectedRevision(req));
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
    if (!validDate(destination) || destination === req.params.date ||
        typeof swap !== "boolean" ||
        !Number.isSafeInteger(targetRevision) || targetRevision < 0 ||
        expectedRevision(req) === undefined) {
      return res.status(400).json({ error: "Expected destination, swap, source and destination revisions" });
    }
    const result = await store.move(db, res.locals.userId, req.params.date,
      destination, expectedRevision(req), targetRevision, swap);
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
    if (error.status === 400 || error.status === 404 || error.status === 409) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error("[DAILY PLANS] Request failed:", error.message);
    res.status(500).json({ error: "Daily plan request failed" });
  });
  return router;
};

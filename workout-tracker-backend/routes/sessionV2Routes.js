const express = require("express");
const { requireUser } = require("../config/auth");
const { validDate } = require("../services/isoDate");
const legacyPlans = require("../services/dailyPlanStore");
const store = require("../services/sessionV2Store");

function revision(req) {
  const header = req.get("If-Match");
  if (!header || !/^(0|[1-9]\d*)$/.test(header) || !Number.isSafeInteger(Number(header))) {
    const error = new Error("If-Match must be a non-negative session revision.");
    error.status = 400;
    throw error;
  }
  return Number(header);
}

module.exports = function createSessionV2Router(db, databaseReady = Promise.resolve(true)) {
  const router = express.Router();
  let ready;
  router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const user = await requireUser(req, res);
    if (!user) return;
    ready ??= databaseReady.then(async (available) => {
      if (!available) return false;
      await legacyPlans.initialize(db);
      await store.initialize(db);
      return true;
    }).catch((error) => {
      console.error("[SESSIONS V2] Storage initialization failed:", error.message);
      return false;
    });
    if (!(await ready)) return res.status(503).json({ error: "Session storage unavailable." });
    res.locals.userId = user.userId;
    next();
  });

  router.get("/capabilities", (_req, res) => {
    res.json({ versions: ["DAY_PLAN v2", "DAILY_ACTUALS v2"], import_idempotency: true });
  });
  router.get("/export", async (_req, res) => {
    res.json(await store.exportDays(db, res.locals.userId));
  });
  router.get("/timeline", async (req, res) => {
    const { kind, from, to } = req.query;
    const limitText = req.query.limit ?? "30";
    const offsetText = req.query.offset ?? "0";
    if (!["plan", "actual"].includes(kind) ||
        (from !== undefined && !validDate(from)) || (to !== undefined && !validDate(to)) ||
        (from !== undefined && to !== undefined && from > to) ||
        typeof limitText !== "string" || !/^[1-9]\d*$/.test(limitText) ||
        !Number.isSafeInteger(Number(limitText)) || Number(limitText) > 100 ||
        typeof offsetText !== "string" || !/^(0|[1-9]\d*)$/.test(offsetText) ||
        !Number.isSafeInteger(Number(offsetText))) {
      return res.status(400).json({ error: "Invalid timeline query." });
    }
    res.json(await store.timeline(db, res.locals.userId, kind, from, to, Number(limitText), Number(offsetText)));
  });
  router.param("date", (req, res, next, date) => {
    if (!validDate(date)) return res.status(400).json({ error: "Invalid date." });
    next();
  });

  for (const [path, kind] of [["plans", "plan"], ["actuals", "actual"]]) {
    router.get(`/${path}/:date`, async (req, res) => {
      const result = await legacyPlans.transaction(db, async (conn) => {
        const table = kind === "plan" ? "daily_plans" : "actuals";
        const rows = await legacyPlans.all(conn, `SELECT 1 FROM ${table} WHERE user_id = ? AND date = ? LIMIT 1`,
          [res.locals.userId, req.params.date]);
        if (rows.length) {
          const error = new Error("A legacy day exists; explicit conversion is required.");
          error.status = 409;
          throw error;
        }
        return store.get(conn, res.locals.userId, kind, req.params.date);
      }, "DEFERRED");
      res.json(result);
    });
    router.put(`/${path}/:date`, async (req, res) => {
      if (req.body?.date !== req.params.date) return res.status(400).json({ error: "Day must match the requested date." });
      res.json(await store.save(db, res.locals.userId, kind, req.body, revision(req)));
    });
  }
  router.put("/plans/:date/sessions/:sessionId/workout-link", async (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, "link")) {
      return res.status(400).json({ error: "Expected an explicit workout link or null." });
    }
    res.json(await store.setWorkoutLink(db, res.locals.userId, req.params.date, req.params.sessionId,
      req.body.link, revision(req)));
  });
  router.post("/plans/:date/move-preview", async (req, res) => {
    const { destination, targetRevision, swap } = req.body || {};
    if (!req.body || Object.keys(req.body).some((key) => !["destination", "targetRevision", "swap"].includes(key))) {
      return res.status(400).json({ error: "Expected move details." });
    }
    res.json(await store.previewMove(db, res.locals.userId, req.params.date, destination,
      revision(req), targetRevision, swap));
  });
  router.post("/plans/:date/move", async (req, res) => {
    const { destination, targetRevision, swap, affectedLinks } = req.body || {};
    if (!req.body || Object.keys(req.body).some((key) => !["destination", "targetRevision", "swap", "affectedLinks"].includes(key))) {
      return res.status(400).json({ error: "Expected move details and the reviewed links." });
    }
    res.json(await store.movePlan(db, res.locals.userId, req.params.date, destination,
      revision(req), targetRevision, swap, affectedLinks));
  });
  router.post("/actuals/import", async (req, res) => {
    if (!req.body || Object.keys(req.body).some((key) => !["date", "session"].includes(key))) {
      return res.status(400).json({ error: "Expected date and session." });
    }
    res.json(await store.importActivity(db, res.locals.userId, req.body.date, req.body.session));
  });
  router.use((error, _req, res, _next) => {
    if ([400, 404, 409, 413].includes(error.status)) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error("[SESSIONS V2] Request failed:", error.message);
    res.status(500).json({ error: "Session request failed." });
  });
  return router;
};

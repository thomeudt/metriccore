const express = require("express");
const { requireUser } = require("../config/auth");
const store = require("../services/exerciseRegistry");
const { transaction } = require("../services/dailyPlanStore");

module.exports = function createExerciseRegistryRouter(db, databaseReady = Promise.resolve(true)) {
  const router = express.Router();
  let ready;
  router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const user = await requireUser(req, res);
    if (!user) return;
    ready ??= databaseReady.then((available) => available ? store.initialize(db).then(() => true) : false).catch((error) => {
      console.error("[EXERCISES] Storage initialization failed:", error.message);
      return false;
    });
    if (!(await ready)) return res.status(503).json({ error: "Exercise storage unavailable." });
    res.locals.userId = user.userId;
    next();
  });
  router.get("/", async (_req, res) => {
    res.json({ catalog: store.catalog, personal: await store.listPersonal(db, res.locals.userId) });
  });
  router.post("/personal", async (req, res) => {
    res.status(201).json({ exercise: await store.createPersonal(db, res.locals.userId, req.body) });
  });
  router.put("/personal/:id", async (req, res) => {
    res.json({ exercise: await store.updatePersonal(db, res.locals.userId, req.params.id, req.body) });
  });
  router.get("/coverage", async (_req, res) => {
    res.json(await transaction(db, (conn) => store.inventory(conn, res.locals.userId)));
  });
  router.post("/coverage/reconcile", async (req, res) => {
    if (!req.body || Object.keys(req.body).some((key) => key !== "fingerprint")) {
      return res.status(400).json({ error: "Expected an inventory fingerprint." });
    }
    res.json(await store.reconcile(db, res.locals.userId, req.body.fingerprint));
  });
  router.put("/coverage/mapping", async (req, res) => {
    res.json(await store.assign(db, res.locals.userId, req.body));
  });
  router.put("/coverage/review", async (req, res) => {
    res.json(await store.review(db, res.locals.userId, req.body));
  });
  router.use((error, _req, res, _next) => {
    if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ error: error.message });
    console.error("[EXERCISES] Request failed:", error.message);
    res.status(500).json({ error: "Exercise registry request failed." });
  });
  return router;
};

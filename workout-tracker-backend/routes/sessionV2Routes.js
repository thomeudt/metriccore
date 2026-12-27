const express = require("express");
const { requireUser } = require("../config/auth");
const { validDate } = require("../services/isoDate");
const legacyPlans = require("../services/dailyPlanStore");
const store = require("../services/sessionV2Store");
const { ensurePlannerSchema, getWorkout } = require("../services/plannerStore");
const { getIntervalsConfig } = require("../services/integrationConfigStore");
const { requestIntervals } = require("../services/intervalsRequest");
const { getPolicy, assertNewDayFormat } = require("../services/sessionCutover");
const { getUserPlanVariantReadOnly } = require("../config/plans");
const { buildDashboardPlanFields } = require("../services/trainingPlanContext");

const activeWorkoutOperations = new Set();
function validReviewedOperation(value) {
  return value === undefined || value === null ||
    (typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === 2 && typeof value.operation_id === "string" && !!value.operation_id &&
      ["prepared", "inflight", "uncertain", "failed", "completed", "released"].includes(value.state));
}

function revision(req) {
  const header = req.get("If-Match");
  if (!header || !/^(0|[1-9]\d*)$/.test(header) || !Number.isSafeInteger(Number(header))) {
    const error = new Error("If-Match must be a non-negative session revision.");
    error.status = 400;
    throw error;
  }
  return Number(header);
}

module.exports = function createSessionV2Router(db, databaseReady = Promise.resolve(true), {
  fetchImpl = global.fetch, loadIntervalsConfig = getIntervalsConfig,
} = {}) {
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

  router.get("/capabilities", async (_req, res) => {
    res.json({
      versions: ["DAY_PLAN v2", "DAILY_ACTUALS v2"],
      import_idempotency: true,
      ...await getPolicy(db),
      write_access: "experimental",
      write_operations: Object.fromEntries([
        "plan", "actual", "import", "workout_link", "move", "workout_sync", "workout_recovery",
      ].map((operation) => [operation, "experimental"])),
    });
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
  router.get("/week", async (req, res) => {
    const { from, to } = req.query;
    if (!validDate(from) || !validDate(to) || from > to ||
        (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > 6) {
      return res.status(400).json({ error: "Range must contain at most seven valid dates." });
    }
    const items = await store.timelineRange(db, res.locals.userId, from, to);
    const variant = await getUserPlanVariantReadOnly(db, res.locals.userId);
    const byDate = {};
    for (let timestamp = Date.parse(`${from}T00:00:00Z`); timestamp <= Date.parse(`${to}T00:00:00Z`); timestamp += 86400000) {
      const date = new Date(timestamp).toISOString().slice(0, 10);
      byDate[date] = variant ? buildDashboardPlanFields(variant, date) : null;
    }
    res.json({ from, to, plans: items.plan, actuals: items.actual, byDate });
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
          const error = new Error("This day is stored in v1 and cannot be accessed as v2.");
          error.status = 409;
          throw error;
        }
        return store.get(conn, res.locals.userId, kind, req.params.date);
      }, "DEFERRED");
      res.json(result);
    });
    router.put(`/${path}/:date`, async (req, res) => {
      if (req.body?.date !== req.params.date) return res.status(400).json({ error: "Day must match the requested date." });
      const expected = revision(req);
      if (expected === 0) await assertNewDayFormat(db, req.params.date, "v2");
      res.json(await store.save(db, res.locals.userId, kind, req.body, expected));
    });
  }
  router.put("/plans/:date/sessions/:sessionId/workout-link", async (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body, "link")) {
      return res.status(400).json({ error: "Expected an explicit workout link or null." });
    }
    res.json(await store.setWorkoutLink(db, res.locals.userId, req.params.date, req.params.sessionId,
      req.body.link, revision(req)));
  });
  router.get("/plans/:date/sessions/:sessionId/workout-sync", async (req, res) => {
    const current = await store.get(db, res.locals.userId, "plan", req.params.date);
    if (!current.day?.sessions.some((session) => session.session_id === req.params.sessionId)) {
      return res.status(404).json({ error: "Planned session not found." });
    }
    res.json({ operation: await store.workoutSyncStatus(db, res.locals.userId, req.params.sessionId) });
  });
  router.post("/plans/:date/sessions/:sessionId/workout-sync", async (req, res) => {
    if (!req.body || Object.keys(req.body).some((key) => !["confirmed", "athlete_id", "workout_type", "reviewed_operation"].includes(key)) ||
        req.body.confirmed !== true || (req.body.athlete_id !== undefined &&
        (typeof req.body.athlete_id !== "string" || !req.body.athlete_id)) ||
        (req.body.workout_type !== undefined && !["WORKOUT", "NOTE"].includes(req.body.workout_type)) ||
        !validReviewedOperation(req.body.reviewed_operation)) {
      return res.status(400).json({ error: "Explicit confirmation and a valid reviewed account are required." });
    }
    const expected = revision(req);
    const config = await loadIntervalsConfig(db, res.locals.userId);
    if (!config) return res.status(404).json({ error: "Intervals.icu is not configured." });
    if ((req.body.athlete_id !== undefined && config.athleteId !== req.body.athlete_id) ||
        (req.body.workout_type !== undefined && config.workoutType !== req.body.workout_type)) {
      return res.status(409).json({ error: "Intervals account or workout type changed; review the upload again." });
    }
    if (!["WORKOUT", "NOTE"].includes(config.workoutType)) {
      return res.status(400).json({ error: "Intervals.icu workout type must be Workout or Note." });
    }
    await ensurePlannerSchema(db);
    const op = await store.beginWorkoutSync(db, res.locals.userId, req.params.date, req.params.sessionId,
      expected, config.athleteId, config.workoutType, req.body.reviewed_operation);
    activeWorkoutOperations.add(op.operation_id);
    try {
      if (op.event_id != null) {
        let existing;
        try {
          const response = await requestIntervals(fetchImpl, config,
            `/athlete/${encodeURIComponent(config.athleteId)}/events/${op.event_id}`);
          if (response.ok) existing = await response.json();
        } catch (error) {
          console.error("[SESSIONS V2] Event verification before upload failed:", error.message);
        }
        if (Number(existing?.id) !== op.event_id || existing.uid !== op.uid) {
          await store.failWorkoutSyncBeforeSend(db, res.locals.userId, req.params.sessionId, op.operation_id);
          return res.status(409).json({ error: "The linked Intervals event could not be verified; nothing was uploaded." });
        }
      }
      await store.markWorkoutSyncSending(db, res.locals.userId, req.params.sessionId, op.operation_id);
      let eventId = null;
      try {
        const response = await requestIntervals(fetchImpl, config,
          `/athlete/${encodeURIComponent(config.athleteId)}/events`, {
            method: "POST", query: { upsertOnUid: true },
            body: { uid: op.uid, start_date_local: op.start_date_local, name: op.name,
              category: config.workoutType, type: "Ride", filename: "workout.zwo", file_contents: op.xml },
          });
        if (!response.ok) throw new Error("Provider did not confirm the event.");
        const data = await response.json();
        eventId = Number(data?.id);
        if (!Number.isSafeInteger(eventId) || eventId < 1 || (op.event_id != null && op.event_id !== eventId)) {
          eventId = null;
          throw new Error("Provider returned an invalid event identity.");
        }
        let verified = data;
        if (data.uid == null) {
          const verification = await requestIntervals(fetchImpl, config,
            `/athlete/${encodeURIComponent(config.athleteId)}/events/${eventId}`);
          if (!verification.ok) throw new Error("Provider event identity could not be verified.");
          verified = await verification.json();
        }
        if (Number(verified?.id) !== eventId || verified.uid !== op.uid) {
          eventId = null;
          throw new Error("Provider returned a mismatched event identity.");
        }
        const result = await store.finishWorkoutSync(db, res.locals.userId, req.params.sessionId, op.operation_id, eventId);
        return res.json(result);
      } catch (error) {
        await store.markWorkoutSyncUncertain(db, res.locals.userId, req.params.sessionId, op.operation_id, eventId);
        console.error("[SESSIONS V2] Workout synchronization not confirmed.");
        return res.status(502).json({ error: "Intervals outcome is uncertain; inspect the operation before retrying.",
          code: "WORKOUT_SYNC_UNCERTAIN" });
      }
    } finally {
      activeWorkoutOperations.delete(op.operation_id);
    }
  });
  router.post("/plans/:date/sessions/:sessionId/workout-sync/delete", async (req, res) => {
    if (!req.body || Object.keys(req.body).some((key) =>
        !["confirmed", "uid", "athlete_id", "event_id", "reviewed_operation"].includes(key)) ||
        req.body.confirmed !== true || !validReviewedOperation(req.body.reviewed_operation) ||
        typeof req.body.uid !== "string" || !req.body.uid || typeof req.body.athlete_id !== "string" ||
        !req.body.athlete_id ||
        !Number.isSafeInteger(req.body.event_id) || req.body.event_id < 1) {
      return res.status(400).json({ error: "Explicit confirmation and the reviewed event identity are required." });
    }
    const config = await loadIntervalsConfig(db, res.locals.userId);
    if (!config) return res.status(404).json({ error: "Intervals.icu is not configured." });
    if (config.athleteId !== req.body.athlete_id) {
      return res.status(409).json({ error: "Intervals account changed; review the deletion again." });
    }
    await ensurePlannerSchema(db);
    const op = await store.beginWorkoutDeletion(db, res.locals.userId, req.params.date, req.params.sessionId,
      revision(req), config.athleteId, config.workoutType, req.body.uid, req.body.event_id, req.body.reviewed_operation);
    activeWorkoutOperations.add(op.operation_id);
    try {
      const eventPath = `/athlete/${encodeURIComponent(config.athleteId)}/events/${op.event_id}`;
      let existing;
      try {
        const response = await requestIntervals(fetchImpl, config, eventPath);
        if (response.ok) existing = await response.json();
      } catch (error) {
        console.error("[SESSIONS V2] Event verification before deletion failed:", error.message);
      }
      if (Number(existing?.id) !== op.event_id || existing.uid !== op.uid) {
        await store.failWorkoutSyncBeforeSend(db, res.locals.userId, req.params.sessionId, op.operation_id);
        return res.status(409).json({ error: "The linked Intervals event could not be verified; nothing was deleted." });
      }
      await store.markWorkoutSyncSending(db, res.locals.userId, req.params.sessionId, op.operation_id);
      try {
        const response = await requestIntervals(fetchImpl, config, eventPath, { method: "DELETE" });
        if (!response.ok) throw new Error("Provider did not confirm the deletion.");
        return res.json(await store.finishWorkoutDeletion(db, res.locals.userId, req.params.sessionId, op.operation_id));
      } catch (error) {
        await store.markWorkoutSyncUncertain(db, res.locals.userId, req.params.sessionId, op.operation_id);
        console.error("[SESSIONS V2] Workout deletion not confirmed.");
        return res.status(502).json({ error: "Intervals deletion is uncertain; inspect the operation before retrying.",
          code: "WORKOUT_SYNC_UNCERTAIN" });
      }
    } finally {
      activeWorkoutOperations.delete(op.operation_id);
    }
  });
  router.post("/plans/:date/sessions/:sessionId/workout-sync/cancel-prepared", async (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 2 || req.body.confirmed !== true ||
        typeof req.body.operation_id !== "string" || !req.body.operation_id) {
      return res.status(400).json({ error: "Explicit confirmation and the operation ID are required." });
    }
    await store.cancelPreparedWorkoutSync(db, res.locals.userId, req.params.date, req.params.sessionId,
      req.body.operation_id);
    return res.json({ cancelled: true });
  });
  router.post("/plans/:date/sessions/:sessionId/workout-sync/release", async (req, res) => {
    if (!req.body || Object.keys(req.body).length !== 5 || req.body.confirmed !== true ||
        req.body.provider_inspected !== true || req.body.prior_processes_stopped !== true ||
        req.body.acknowledge_delayed_write !== true ||
        typeof req.body.operation_id !== "string" || !req.body.operation_id) {
      return res.status(400).json({ error: "Explicit inspection and risk confirmations are required." });
    }
    if (activeWorkoutOperations.has(req.body.operation_id)) {
      return res.status(409).json({ error: "This operation is still active in this server process." });
    }
    await store.releaseUncertainWorkoutSync(db, res.locals.userId, req.params.date, req.params.sessionId,
      req.body.operation_id);
    return res.json({ released: true, external_outcome: "unknown" });
  });
  router.post("/plans/:date/sessions/:sessionId/workout-sync/reconcile", async (req, res) => {
    if (!req.body || Object.keys(req.body).some((key) => !["confirmed", "event_id", "operation_id"].includes(key)) ||
        req.body.confirmed !== true ||
        (req.body.operation_id !== undefined &&
          (typeof req.body.operation_id !== "string" || !req.body.operation_id)) ||
        !Number.isSafeInteger(req.body.event_id) || req.body.event_id < 1) {
      return res.status(400).json({ error: "Explicit confirmation and an event ID are required." });
    }
    const op = await store.workoutSyncStatus(db, res.locals.userId, req.params.sessionId);
    if (!op || op.date !== req.params.date || op.state !== "uncertain") {
      return res.status(409).json({ error: "No unresolved synchronization exists for this session." });
    }
    if (req.body.operation_id !== undefined && req.body.operation_id !== op.operation_id) {
      return res.status(409).json({ error: "The operation changed; review its status again." });
    }
    if (activeWorkoutOperations.has(op.operation_id)) {
      return res.status(409).json({ error: "This operation is still active in this server process." });
    }
    const config = await loadIntervalsConfig(db, res.locals.userId);
    if (!config || config.athleteId !== op.athlete_id) {
      return res.status(409).json({ error: "The original Intervals account is required to reconcile." });
    }
    if (op.operation_kind === "delete") {
      if (req.body.event_id !== op.event_id) return res.status(409).json({ error: "The event ID does not match." });
      let response;
      try {
        response = await requestIntervals(fetchImpl, config,
          `/athlete/${encodeURIComponent(config.athleteId)}/events/${op.event_id}`);
      } catch {
        return res.status(502).json({ error: "Intervals event could not be verified; deletion remains unresolved." });
      }
      if (response.status !== 404) {
        return res.status(response.ok ? 409 : 502)
          .json({ error: "Intervals did not confirm the event is absent; deletion remains unresolved." });
      }
      return res.json(await store.finishWorkoutDeletion(db, res.locals.userId, req.params.sessionId, op.operation_id));
    }
    if (op.operation_kind !== "upload") return res.status(409).json({ error: "Unknown workout operation." });
    let response, event;
    try {
      response = await requestIntervals(fetchImpl, config,
        `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.body.event_id}`);
      if (response.ok) event = await response.json();
    } catch {
      return res.status(502).json({ error: "Intervals event could not be verified; synchronization remains unresolved." });
    }
    if (!response.ok) return res.status(502).json({ error: "Intervals event could not be verified; synchronization remains unresolved." });
    const workout = await getWorkout(db, res.locals.userId, op.workout_id);
    if (Number(event?.id) !== req.body.event_id || event.uid !== op.uid ||
        event.start_date_local !== op.start_date_local ||
        !workout || event.name !== workout.original.name ||
        event.category !== op.workout_type) {
      return res.status(409).json({ error: "The provider event does not match the pending synchronization." });
    }
    let download, xml;
    try {
      download = await requestIntervals(fetchImpl, config,
        `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.body.event_id}/download.zwo`);
      if (download.ok) xml = await download.text();
    } catch {
      return res.status(502).json({ error: "Intervals workout could not be verified; synchronization remains unresolved." });
    }
    if (!download.ok) return res.status(502).json({ error: "Intervals workout could not be verified; synchronization remains unresolved." });
    if (xml !== workout.xml) {
      return res.status(409).json({ error: "The downloaded workout does not exactly match the pending upload." });
    }
    res.json(await store.finishWorkoutSync(db, res.locals.userId, req.params.sessionId, op.operation_id, req.body.event_id));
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
    if ([400, 404, 409, 413, 503].includes(error.status)) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    console.error("[SESSIONS V2] Request failed:", error.message);
    res.status(500).json({ error: "Session request failed." });
  });
  return router;
};

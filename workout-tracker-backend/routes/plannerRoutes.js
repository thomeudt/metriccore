const express = require("express");
const { requireUser } = require("../config/auth");
const {
  deleteScheduledWorkout,
  getFtp,
  getWorkout,
  listScheduledWorkouts,
  saveFtp,
  saveScheduledWorkout,
  saveWorkout,
} = require("../services/plannerStore");

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WORKOUT_XML_LENGTH = 512 * 1024;
const MAX_ORIGINAL_JSON_LENGTH = 256 * 1024;

function isDate(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function hasExactKeys(value, requiredKeys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === requiredKeys.length &&
    requiredKeys.every((key) => Object.hasOwn(value, key));
}

function exactQuery(query, allowedKeys = []) {
  return Object.keys(query).every((key) => allowedKeys.includes(key));
}

function validFtp(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 2000;
}

function createPlannerRouter(db) {
  const router = express.Router();

  router.get("/api/planner/ftp", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    try {
      res.json(await getFtp(db, user.userId));
    } catch (error) {
      console.error("[PLANNER] Could not load FTP settings:", error.message);
      res.status(500).json({ error: "Could not load planner FTP settings" });
    }
  });

  router.put("/api/planner/ftp", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!hasExactKeys(req.body, ["reference_ftp", "working_ftp"]) ||
        !validFtp(req.body.reference_ftp) || !validFtp(req.body.working_ftp)) {
      return res.status(400).json({ error: "Both FTP values must be positive numbers" });
    }
    try {
      res.json(await saveFtp(db, user.userId, req.body.reference_ftp, req.body.working_ftp));
    } catch (error) {
      console.error("[PLANNER] Could not save FTP settings:", error.message);
      res.status(500).json({ error: "Could not save planner FTP settings" });
    }
  });

  router.put("/api/planner/workouts/:workoutId", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { workoutId } = req.params;
    const body = req.body;
    if (!exactQuery(req.query) || !ID_PATTERN.test(workoutId) ||
        !hasExactKeys(body, ["workout_id", "original", "xml"]) ||
        body.workout_id !== workoutId ||
        !body.original || typeof body.original !== "object" || Array.isArray(body.original) ||
        typeof body.xml !== "string" || !body.xml.trim() ||
        Buffer.byteLength(body.xml, "utf8") > MAX_WORKOUT_XML_LENGTH ||
        Buffer.byteLength(JSON.stringify(body.original), "utf8") > MAX_ORIGINAL_JSON_LENGTH) {
      return res.status(400).json({ error: "Workout record is invalid" });
    }
    try {
      res.json(await saveWorkout(db, user.userId, workoutId, body.original, body.xml));
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      console.error("[PLANNER] Could not save workout:", error.message);
      res.status(500).json({ error: "Could not save planner workout" });
    }
  });

  router.get("/api/planner/workouts/:workoutId", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query) || !ID_PATTERN.test(req.params.workoutId)) {
      return res.status(400).json({ error: "Workout ID is invalid" });
    }
    try {
      const workout = await getWorkout(db, user.userId, req.params.workoutId);
      if (!workout) return res.status(404).json({ error: "Workout not found" });
      res.json(workout);
    } catch (error) {
      console.error("[PLANNER] Could not load workout:", error.message);
      res.status(500).json({ error: "Could not load planner workout" });
    }
  });

  router.get("/api/planner/scheduled-workouts", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { from, to } = req.query;
    if (!exactQuery(req.query, ["from", "to"]) || !isDate(from) || !isDate(to) || from > to) {
      return res.status(400).json({ error: "A valid from/to date range is required" });
    }
    try {
      res.json({ items: await listScheduledWorkouts(db, user.userId, from, to) });
    } catch (error) {
      console.error("[PLANNER] Could not load scheduled workouts:", error.message);
      res.status(500).json({ error: "Could not load scheduled workouts" });
    }
  });

  router.put("/api/planner/scheduled-workouts/:uid", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const body = req.body;
    if (!exactQuery(req.query) || !ID_PATTERN.test(req.params.uid) ||
        !hasExactKeys(body, ["uid", "date", "workout_id", "event_id"]) ||
        body.uid !== req.params.uid || !isDate(body.date) ||
        !ID_PATTERN.test(body.workout_id || "") ||
        !Number.isSafeInteger(body.event_id) || body.event_id <= 0) {
      return res.status(400).json({ error: "Scheduled workout record is invalid" });
    }
    try {
      await saveScheduledWorkout(db, user.userId, body);
      res.json({ saved: true });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      console.error("[PLANNER] Could not save scheduled workout:", error.message);
      res.status(500).json({ error: "Could not save scheduled workout" });
    }
  });

  router.delete("/api/planner/scheduled-workouts/:eventId", async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query) || !/^[1-9]\d{0,14}$/.test(req.params.eventId) ||
        !Number.isSafeInteger(Number(req.params.eventId))) {
      return res.status(400).json({ error: "Event ID is invalid" });
    }
    try {
      await deleteScheduledWorkout(db, user.userId, Number(req.params.eventId));
      res.json({ deleted: true });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      console.error("[PLANNER] Could not delete scheduled workout:", error.message);
      res.status(500).json({ error: "Could not delete scheduled workout" });
    }
  });

  return router;
}

module.exports = { createPlannerRouter, isDate };

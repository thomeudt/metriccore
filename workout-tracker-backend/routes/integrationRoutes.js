const express = require("express");
const { requireUser } = require("../config/auth");
const {
  deleteIntervalsConfig,
  getEncryptionKey,
  getIntervalsConfig,
  saveIntervalsConfig,
  WORKOUT_TYPES,
} = require("../services/integrationConfigStore");

const INTERVALS_API = "https://intervals.icu/api/v1";
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const UID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const MAX_XML_LENGTH = 512 * 1024;
const SECRET_FIELD_PATTERN = /(?:api.?key|authorization|access.?token|refresh.?token|secret|password)/i;

function isDate(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function exactObject(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));
}

function exactQuery(query, keys) {
  return Object.keys(query).every((key) => keys.includes(key));
}

function isObjectArray(value) {
  return Array.isArray(value) &&
    value.every((item) => item && typeof item === "object" && !Array.isArray(item));
}

function sanitizeProviderValue(value) {
  if (Array.isArray(value)) return value.map(sanitizeProviderValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SECRET_FIELD_PATTERN.test(key))
    .map(([key, child]) => [key, sanitizeProviderValue(child)]));
}

function validDateRange(from, to) {
  return isDate(from) && isDate(to) && from <= to;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function createIntegrationRouter(db, {
  fetchImpl = global.fetch,
  encryptionKeyConfigured = () => Boolean(getEncryptionKey()),
} = {}) {
  const router = express.Router();

  async function currentUser(req, res) {
    return requireUser(req, res);
  }

  async function loadConfig(userId, res, { missingIsError = true } = {}) {
    const config = await getIntervalsConfig(db, userId);
    if (!config && missingIsError) {
      res.status(404).json({ error: "Intervals.icu is not configured" });
      return null;
    }
    return config;
  }

  async function requestIntervals(config, path, {
    method = "GET",
    query,
    body,
  } = {}) {
    const url = new URL(`${INTERVALS_API}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const options = {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`API_KEY:${config.apiKey}`).toString("base64")}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    };
    if (body !== undefined) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetchImpl(url.toString(), options);
  }

  async function proxy(req, res, config, path, options, shape) {
    try {
      const response = await requestIntervals(config, path, options);
      if (!response.ok) {
        return res.status(502).json({ error: "Intervals.icu request failed", upstream_status: response.status });
      }
      const payload = await readJson(response);
      const shaped = shape(payload);
      if (!shaped) return res.status(502).json({ error: "Intervals.icu returned an invalid response" });
      return res.json(sanitizeProviderValue(shaped));
    } catch {
      return res.status(502).json({ error: "Could not connect to Intervals.icu" });
    }
  }

  router.get("/api/integrations/intervals", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    try {
      const config = await loadConfig(user.userId, res, { missingIsError: false });
      res.json({
        connected: Boolean(config),
        athleteId: config?.athleteId || "",
        workoutType: config?.workoutType || "WORKOUT",
        updatedAt: config?.updatedAt || null,
        encryptionConfigured: encryptionKeyConfigured(),
      });
    } catch {
      res.status(500).json({ error: "Could not load integration settings" });
    }
  });

  router.get("/api/integrations/intervals/config", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    try {
      const config = await loadConfig(user.userId, res, { missingIsError: false });
      res.json(config
        ? { connected: true, athlete_id: config.athleteId, workout_type: config.workoutType }
        : { connected: false });
    } catch {
      res.status(500).json({ error: "Could not load Intervals.icu configuration" });
    }
  });

  router.put("/api/integrations/intervals", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!encryptionKeyConfigured()) {
      return res.status(503).json({ error: "Integration credential encryption is not configured" });
    }
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => !["athleteId", "apiKey", "workoutType"].includes(key))) {
      return res.status(400).json({ error: "Intervals.icu settings are invalid" });
    }
    try {
      await saveIntervalsConfig(db, user.userId, {
        athleteId: body.athleteId,
        apiKey: body.apiKey,
        workoutType: body.workoutType ?? "WORKOUT",
      });
      res.json({ connected: true, athleteId: body.athleteId, workoutType: body.workoutType ?? "WORKOUT" });
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      res.status(500).json({ error: "Could not save integration settings" });
    }
  });

  router.post("/api/integrations/intervals/test", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query) ||
        (req.body !== undefined && (!req.body || typeof req.body !== "object" ||
          Array.isArray(req.body) || Object.keys(req.body).length !== 0))) {
      return res.status(400).json({ error: "Test request is invalid" });
    }
    try {
      const config = await loadConfig(user.userId, res);
      if (!config) return;
      const response = await requestIntervals(config, `/athlete/${encodeURIComponent(config.athleteId)}`);
      if (!response.ok) return res.status(502).json({ connected: false, error: "Intervals.icu rejected the connection" });
      res.json({ connected: true, athleteId: config.athleteId });
    } catch {
      res.status(502).json({ connected: false, error: "Could not connect to Intervals.icu" });
    }
  });

  router.delete("/api/integrations/intervals", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    try {
      await deleteIntervalsConfig(db, user.userId);
      res.json({ connected: false });
    } catch {
      res.status(500).json({ error: "Could not remove integration settings" });
    }
  });

  router.get("/api/integrations/intervals/profile", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query, ["allow_missing_ftp"]) ||
        (req.query.allow_missing_ftp !== undefined && !["true", "false"].includes(req.query.allow_missing_ftp))) {
      return res.status(400).json({ error: "Invalid profile query" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    const root = `/athlete/${encodeURIComponent(config.athleteId)}`;
    try {
      const [athleteResponse, sportResponse] = await Promise.all([
        requestIntervals(config, root),
        requestIntervals(config, `${root}/sport-settings/Ride`),
      ]);
      if (!athleteResponse.ok || !sportResponse.ok) {
        return res.status(502).json({ error: "Intervals.icu request failed" });
      }
      const [athlete, sport] = await Promise.all([readJson(athleteResponse), readJson(sportResponse)]);
      const weight = athlete?.weight ?? athlete?.icu_weight ?? null;
      if (!athlete || typeof athlete !== "object" || Array.isArray(athlete) ||
          !sport || typeof sport !== "object" || Array.isArray(sport) ||
          !Number.isSafeInteger(sport.id) ||
          !((req.query.allow_missing_ftp === "true" && (sport.ftp === null || sport.ftp === undefined)) ||
            (typeof sport.ftp === "number" && Number.isFinite(sport.ftp) && sport.ftp > 0)) ||
          (weight !== null && (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0))) {
        return res.status(502).json({ error: "Intervals.icu returned an invalid response" });
      }
      const profile = { id: sport.id, ftp: sport.ftp ?? null, weight };
      for (const field of ["indoor_ftp", "power_zones", "power_zone_names", "hr_zones"]) {
        if (sport[field] !== undefined) profile[field] = sport[field];
      }
      return res.json(sanitizeProviderValue({ profile }));
    } catch {
      return res.status(502).json({ error: "Could not connect to Intervals.icu" });
    }
  });

  router.get("/api/integrations/intervals/events", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const { from, to } = req.query;
    if (!exactQuery(req.query, ["from", "to"]) || !validDateRange(from, to)) {
      return res.status(400).json({ error: "A valid from/to date range is required" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/athlete/${encodeURIComponent(config.athleteId)}/events`, {
      query: { oldest: from, newest: to },
    }, (payload) => isObjectArray(payload) ? { items: payload } : null);
  });

  router.post("/api/integrations/intervals/events", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query, ["upsert"]) ||
        (req.query.upsert !== undefined && !["true", "false"].includes(req.query.upsert))) {
      return res.status(400).json({ error: "Invalid upsert parameter" });
    }
    const body = req.body;
    if (!exactObject(body, ["uid", "date", "name", "zwo_xml"]) ||
        !UID_PATTERN.test(body.uid || "") || !isDate(body.date) ||
        typeof body.name !== "string" || !body.name.trim() || body.name.length > 200 ||
        typeof body.zwo_xml !== "string" || !body.zwo_xml.trim() ||
        Buffer.byteLength(body.zwo_xml, "utf8") > MAX_XML_LENGTH) {
      return res.status(400).json({ error: "Intervals.icu event is invalid" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    if (!["WORKOUT", "NOTE"].includes(config.workoutType)) {
      return res.status(400).json({
        error: "The configured event type cannot be mapped to an Intervals.icu category; choose Workout or Note",
      });
    }
    return proxy(req, res, config, `/athlete/${encodeURIComponent(config.athleteId)}/events`, {
      method: "POST",
      query: { upsertOnUid: req.query.upsert === "true" },
      body: {
        uid: body.uid,
        start_date_local: `${body.date}T00:00:00`,
        name: body.name,
        category: config.workoutType,
        type: "Ride",
        filename: "workout.zwo",
        file_contents: body.zwo_xml,
      },
    }, (event) => {
      const id = Number(event?.id);
      return Number.isSafeInteger(id) && id > 0 ? { id } : null;
    });
  });

  router.get("/api/integrations/intervals/events/:eventId", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!/^[1-9]\d{0,14}$/.test(req.params.eventId) ||
        !Number.isSafeInteger(Number(req.params.eventId))) return res.status(400).json({ error: "Event ID is invalid" });
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config,
      `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.params.eventId}`, {},
      (event) => event && typeof event === "object" && !Array.isArray(event) ? { event } : null);
  });

  router.delete("/api/integrations/intervals/events/:eventId", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!/^[1-9]\d{0,14}$/.test(req.params.eventId) ||
        !Number.isSafeInteger(Number(req.params.eventId))) return res.status(400).json({ error: "Event ID is invalid" });
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config,
      `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.params.eventId}`, { method: "DELETE" },
      () => ({ deleted: true }));
  });

  router.get("/api/integrations/intervals/activities", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const { from, to, type } = req.query;
    if (!exactQuery(req.query, ["from", "to", "type"]) ||
        !validDateRange(from, to) ||
        (type !== undefined && (typeof type !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(type)))) {
      return res.status(400).json({ error: "Activity query is invalid" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/athlete/${encodeURIComponent(config.athleteId)}/activities`, {
      query: { oldest: from, newest: to, type },
    }, (payload) => isObjectArray(payload) ? { items: payload } : null);
  });

  router.get("/api/integrations/intervals/activities/:activityId", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!ID_PATTERN.test(req.params.activityId)) return res.status(400).json({ error: "Activity ID is invalid" });
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/activity/${encodeURIComponent(req.params.activityId)}`, {},
      (activity) => activity && typeof activity === "object" && !Array.isArray(activity) ? { activity } : null);
  });

  router.get("/api/integrations/intervals/activities/:activityId/laps", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!ID_PATTERN.test(req.params.activityId)) return res.status(400).json({ error: "Activity ID is invalid" });
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/activity/${encodeURIComponent(req.params.activityId)}/laps`, {},
      (payload) => isObjectArray(payload) ? { items: payload } : null);
  });

  router.get("/api/integrations/intervals/activities/:activityId/streams", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const { activityId } = req.params;
    const { types, stride } = req.query;
    if (!exactQuery(req.query, ["types", "stride"]) ||
        !ID_PATTERN.test(activityId) || typeof types !== "string" ||
        !/^[A-Za-z][A-Za-z0-9_-]{0,39}(,[A-Za-z][A-Za-z0-9_-]{0,39}){0,19}$/.test(types) ||
        (stride !== undefined && (!/^\d{1,4}$/.test(stride) || Number(stride) < 1 || Number(stride) > 1000))) {
      return res.status(400).json({ error: "Stream query is invalid" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/activity/${encodeURIComponent(activityId)}/streams`, {
      query: { types, stride },
    }, (payload) => Array.isArray(payload) &&
      payload.every((item) => item && typeof item === "object" && typeof item.type === "string" &&
        Array.isArray(item.data) && item.data.every((sample) =>
          sample === null || (typeof sample === "number" && Number.isFinite(sample))))
      ? { items: payload }
      : null);
  });

  router.get("/api/integrations/intervals/training-load", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const { from, to } = req.query;
    if (!exactQuery(req.query, ["from", "to"]) || !validDateRange(from, to)) {
      return res.status(400).json({ error: "A valid from/to date range is required" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    return proxy(req, res, config, `/athlete/${encodeURIComponent(config.athleteId)}/wellness`, {
      query: { oldest: from, newest: to },
    }, (payload) => {
      if (!Array.isArray(payload)) return null;
      const items = payload.map((item) => ({
        id: item?.id,
        ctl: item?.ctl ?? null,
        atl: item?.atl ?? null,
      }));
      if (items.some((item) => !isDate(item.id) ||
          (item.ctl !== null && (typeof item.ctl !== "number" || !Number.isFinite(item.ctl))) ||
          (item.atl !== null && (typeof item.atl !== "number" || !Number.isFinite(item.atl))))) return null;
      return { items };
    });
  });

  router.put("/api/integrations/intervals/profile/ftp", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query)) return res.status(400).json({ error: "Query parameters are not supported" });
    if (!exactObject(req.body, ["ftp"]) ||
        typeof req.body.ftp !== "number" || !Number.isFinite(req.body.ftp) ||
        req.body.ftp <= 0 || req.body.ftp > 2000) {
      return res.status(400).json({ error: "FTP must be a positive number" });
    }
    let config;
    try {
      config = await loadConfig(user.userId, res);
      if (!config) return;
    } catch {
      return res.status(500).json({ error: "Could not load Intervals.icu settings" });
    }
    const root = `/athlete/${encodeURIComponent(config.athleteId)}`;
    let sport;
    try {
      const response = await requestIntervals(config, `${root}/sport-settings/Ride`);
      if (!response.ok) return res.status(502).json({ error: "Intervals.icu request failed" });
      sport = await readJson(response);
    } catch {
      return res.status(502).json({ error: "Could not connect to Intervals.icu" });
    }
    if (!sport || typeof sport !== "object" || Array.isArray(sport) || !Number.isSafeInteger(sport.id)) {
      return res.status(502).json({ error: "Intervals.icu returned an invalid response" });
    }
    return proxy(req, res, config, `${root}/sport-settings/${sport.id}`, {
      method: "PUT",
      body: { ftp: req.body.ftp },
    }, (payload) => payload === null || (payload && typeof payload === "object") ? { updated: true } : null);
  });

  return router;
}

function stringId(value) {
  return typeof value === "string" && value.length > 0;
}

module.exports = createIntegrationRouter;
module.exports.sanitizeProviderValue = sanitizeProviderValue;
module.exports.WORKOUT_TYPES = WORKOUT_TYPES;

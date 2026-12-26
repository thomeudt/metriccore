const express = require("express");
const { requireUser } = require("../config/auth");
const {
  deleteIntervalsConfig,
  getEncryptionKey,
  getIntervalsConfig,
  saveIntervalsConfig,
  WORKOUT_TYPES,
} = require("../services/integrationConfigStore");
const { requestIntervals: sendIntervalsRequest } = require("../services/intervalsRequest");
const { reserveLegacyEventWrite, markLegacyEventSending, settleLegacyEventWrite, getLegacyEventWrite,
  resolveLegacyEventWrite } = require("../services/sessionExternalGuard");

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const UID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const MAX_XML_LENGTH = 512 * 1024;
const SECRET_FIELD_PATTERN = /(?:api.?key|authorization|access.?token|refresh.?token|secret|password)/i;
const activeLegacyWrites = new Set();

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

function exactQuery(query, keys = []) {
  return Object.keys(query).every((key) => keys.includes(key));
}

function validWriteTarget(type, target) {
  return ["uid", "event"].includes(type) && typeof target === "string" &&
    (type === "uid" ? UID_PATTERN.test(target) : /^[1-9]\d{0,14}$/.test(target));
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
    return sendIntervalsRequest(fetchImpl, config, path, { method, query, body });
  }

  async function proxy(req, res, config, path, options, shape, reservation = null) {
    const reservations = reservation ? (Array.isArray(reservation) ? reservation : [reservation]) : [];
    async function settle(confirmed) {
      for (const item of reservations) {
        await settleLegacyEventWrite(db, item.userId, item.operationId, confirmed);
      }
    }
    try {
      if (reservations[0]?.operationId) {
        await markLegacyEventSending(db, reservations[0].userId, reservations[0].operationId);
      }
      const response = await requestIntervals(config, path, options);
      if (!response.ok) {
        await settle(false);
        return res.status(502).json({ error: "Intervals.icu request failed", upstream_status: response.status });
      }
      const payload = await readJson(response);
      const shaped = shape(payload);
      if (!shaped) {
        await settle(false);
        return res.status(502).json({ error: "Intervals.icu returned an invalid response" });
      }
      await settle(true);
      return res.json(sanitizeProviderValue(shaped));
    } catch (error) {
      if (reservations.length) {
        try {
          await settle(false);
        } catch {
          console.error("[INTERVALS] Could not update external-write state.");
        }
      }
      if (error.status === 409) return res.status(409).json({ error: error.message });
      return res.status(502).json({ error: "Could not connect to Intervals.icu" });
    } finally {
      for (const item of reservations) activeLegacyWrites.delete(item.operationId);
    }
  }

  async function reserveEvent(userId, type, value, details, res, operationId = null) {
    try {
      const reservedId = await reserveLegacyEventWrite(db, userId, type, value, details, operationId);
      if (reservedId) activeLegacyWrites.add(reservedId);
      return { userId, operationId: reservedId };
    } catch (error) {
      if (error.status === 409) res.status(409).json({ error: error.message });
      else {
        console.error("[INTERVALS] Could not reserve external write:", error.message);
        res.status(500).json({ error: "Could not reserve external event write" });
      }
      return null;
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
    const reservation = await reserveEvent(user.userId, "uid", body.uid, {
      athlete_id: config.athleteId, date: body.date, name: body.name,
      category: config.workoutType, xml: body.zwo_xml,
    }, res);
    if (!reservation) return;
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
    }, reservation);
  });

  router.post("/api/integrations/intervals/events/reconcile-write", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const body = req.body;
    if (!exactQuery(req.query) || !exactObject(body, ["type", "target", "event_id", "confirmed"]) ||
        !["uid", "event"].includes(body.type) || typeof body.target !== "string" ||
        (body.type === "uid" ? !UID_PATTERN.test(body.target) : !/^[1-9]\d{0,14}$/.test(body.target)) ||
        !Number.isSafeInteger(body.event_id) || body.event_id < 1 || body.confirmed !== true ||
        (body.type === "event" && body.target !== String(body.event_id))) {
      return res.status(400).json({ error: "Explicit confirmation and a valid event identity are required" });
    }
    try {
      const operation = await getLegacyEventWrite(db, user.userId, body.type, body.target);
      if (!operation || operation.state !== "uncertain") {
        return res.status(409).json({ error: "No uncertain external write exists for this identity" });
      }
      if (activeLegacyWrites.has(operation.operation_id)) {
        return res.status(409).json({ error: "This operation is still active in this server process" });
      }
      const config = await getIntervalsConfig(db, user.userId);
      if (!config || config.athleteId !== operation.details.athlete_id) {
        return res.status(409).json({ error: "The original Intervals.icu account is required" });
      }
      const eventPath = `/athlete/${encodeURIComponent(config.athleteId)}/events/${body.event_id}`;
      const response = await requestIntervals(config, eventPath);
      if (body.type === "event") {
        if (response.status !== 404) return res.status(409).json({ error: "The event absence could not be verified" });
      } else {
        if (!response.ok) return res.status(502).json({ error: "Intervals.icu event could not be verified" });
        const event = await readJson(response);
        const details = operation.details;
        if (Number(event?.id) !== body.event_id || event.uid !== body.target ||
            event.start_date_local !== `${details.date}T00:00:00` || event.name !== details.name ||
            event.category !== details.category) {
          return res.status(409).json({ error: "Intervals.icu event does not match the unresolved write" });
        }
        const download = await requestIntervals(config, `${eventPath}/download.zwo`);
        if (!download.ok) return res.status(502).json({ error: "Intervals.icu workout could not be verified" });
        if (await download.text() !== details.xml) {
          return res.status(409).json({ error: "Downloaded workout does not exactly match the unresolved write" });
        }
      }
      await settleLegacyEventWrite(db, user.userId, operation.operation_id, true);
      return res.json({ reconciled: true });
    } catch (error) {
      console.error("[INTERVALS] Could not reconcile external write:", error.message);
      return res.status(502).json({ error: "Could not verify the external write; it remains unresolved" });
    }
  });

  router.get("/api/integrations/intervals/events/write-status", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    if (!exactQuery(req.query, ["type", "target"]) || !validWriteTarget(req.query.type, req.query.target)) {
      return res.status(400).json({ error: "A valid external write target is required" });
    }
    try {
      const operation = await getLegacyEventWrite(db, user.userId, req.query.type, req.query.target);
      return res.json({ operation: operation ? {
        operation_id: operation.operation_id, state: operation.state, athlete_id: operation.details.athlete_id,
        type: req.query.type, target: req.query.target,
      } : null });
    } catch (error) {
      console.error("[INTERVALS] Could not inspect external write:", error.message);
      return res.status(500).json({ error: "Could not inspect external write" });
    }
  });

  router.post("/api/integrations/intervals/events/resolve-write", async (req, res) => {
    const user = await currentUser(req, res);
    if (!user) return;
    const body = req.body;
    const prepared = body?.action === "cancel-prepared";
    const expected = prepared ? ["type", "target", "operation_id", "action", "confirmed"]
      : ["type", "target", "operation_id", "action", "confirmed", "provider_inspected",
        "prior_processes_stopped", "acknowledge_delayed_write"];
    if (!exactQuery(req.query) || !exactObject(body, expected) || !validWriteTarget(body.type, body.target) ||
        typeof body.operation_id !== "string" || !body.operation_id || body.confirmed !== true ||
        (!prepared && (body.action !== "release" || body.provider_inspected !== true ||
          body.prior_processes_stopped !== true || body.acknowledge_delayed_write !== true))) {
      return res.status(400).json({ error: "Explicit operation and risk confirmations are required" });
    }
    if (!prepared && activeLegacyWrites.has(body.operation_id)) {
      return res.status(409).json({ error: "This operation is still active in this server process" });
    }
    try {
      await resolveLegacyEventWrite(db, user.userId, body.type, body.target, body.operation_id, prepared);
      return res.json(prepared ? { cancelled: true } : { released: true, external_outcome: "unknown" });
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      console.error("[INTERVALS] Could not resolve external write:", error.message);
      return res.status(500).json({ error: "Could not resolve external write" });
    }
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
    const reservation = await reserveEvent(user.userId, "event", req.params.eventId,
      { athlete_id: config.athleteId }, res);
    if (!reservation) return;
    const reservations = [reservation];
    if (reservation.operationId) {
      let existing;
      try {
        const response = await requestIntervals(config,
          `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.params.eventId}`);
        if (response.ok) existing = await readJson(response);
      } catch (error) {
        console.error("[INTERVALS] Could not verify event before deletion:", error.message);
      }
      if (Number(existing?.id) !== Number(req.params.eventId) ||
          (existing.uid != null && (typeof existing.uid !== "string" || !UID_PATTERN.test(existing.uid)))) {
        await settleLegacyEventWrite(db, user.userId, reservation.operationId, true);
        activeLegacyWrites.delete(reservation.operationId);
        return res.status(409).json({ error: "The Intervals event could not be verified; nothing was deleted" });
      }
      if (existing.uid) {
        const related = await reserveEvent(user.userId, "uid", existing.uid,
          { athlete_id: config.athleteId }, res, reservation.operationId);
        if (!related) {
          await settleLegacyEventWrite(db, user.userId, reservation.operationId, true);
          activeLegacyWrites.delete(reservation.operationId);
          return;
        }
        reservations.push(related);
      }
    }
    return proxy(req, res, config,
      `/athlete/${encodeURIComponent(config.athleteId)}/events/${req.params.eventId}`, { method: "DELETE" },
      () => ({ deleted: true }), reservations);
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
    return proxy(req, res, config, `/activity/${encodeURIComponent(req.params.activityId)}/intervals`, {},
      (payload) => payload && isObjectArray(payload.icu_intervals) ? { items: payload.icu_intervals } : null);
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

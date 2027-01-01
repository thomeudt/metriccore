require("dotenv").config();

const express = require('express');

const cors = require('cors');
const path = require('path');
const { isDeepStrictEqual } = require("node:util");
const { importActuals } = require("./services/importActuals");
const { patchDay, updateSets, validSetElements, version: actualVersion } = require("./services/actuals");
const { validDate } = require("./services/isoDate");
const { actualRules, validateChanged } = require("./services/domainValidation");
const { withLegacySnapshot, asUpgradeError } = require("./services/legacyCompatibility");
const { upgradeRequired, isVersionedDocument } = require("./services/sessionVersionGuard");
const { assertRetainedFields } = require("./services/retainedFields");
const { all, run, transaction } = require("./services/dailyPlanStore");
const { initializeActualRevisions } = require("./services/actualRevisions");
const { getPolicy, initializePolicy, assertNewDayFormat, assertLegacyCutoverWrite } = require("./services/sessionCutover");
const { initialize: initializeHealthObservations } = require("./services/healthObservationStore");

const db = require("./db/connection");
const { migrateCoachChat } = require("./services/identityStore");
const databaseReady = migrateCoachChat(db).then(() => transaction(db, initializePolicy)).then(async () => {
  await require("./services/dailyPlanStore").initialize(db);
  await require("./services/sessionV2Store").initialize(db);
  await initializeHealthObservations(db);
  return true;
}).catch((error) => {
  console.error("[DB] Initialization failed:", error.message);
  return false;
});
const actualsReady = databaseReady.then(async (available) => {
  if (!available) return false;
  await require("./services/exerciseRegistry").initialize(db);
  await initializeActualRevisions(db);
  return true;
}).catch((error) => {
  console.error("[ACTUALS] Revision initialization failed:", error.message);
  return false;
});
const { requireUser, requireCsrf } = require("./config/auth");
const {
  getOidcResourceConfig,
  getProtectedResourceMetadata,
  getProtectedResourceMetadataUrl,
} = require("./services/oidcAccessToken");
const { createOidcRouter } = require("./services/oidcBrowser");
const createAuthRouter = require("./routes/authRoutes");
const createIntegrationRouter = require("./routes/integrationRoutes");
const { createPlannerRouter } = require("./routes/plannerRoutes");
const { loadAllPlans } = require("./config/plans");
const createMasterplanRouter = require("./routes/masterplanRoutes");
const createDailyPlanRouter = require("./routes/dailyPlanRoutes");
const createTrainingRouter = require("./routes/trainingRoutes");
const createCoachingContextRouter = require("./routes/coachingContextRoutes");
const createNutritionRouter  = require("./routes/nutritionRoutes");
const createStatsRouter  = require("./routes/statsRoutes");
const createMeasurementsRouter = require("./routes/measurementsRoutes.js");
const createPhotosRouter = require("./routes/photosRoutes.js");
const createCheckinRouter = require("./routes/checkinRoutes.js");
const createExerciseRegistryRouter = require("./routes/exerciseRegistryRoutes");
const createHealthRouter = require("./routes/healthRoutes");
const createConnectRouter = require("./routes/connectRoutes");
const app = express();
const PORT = process.env.PORT || 8000;

// Middleware
const webOrigin = process.env.METRICCORE_WEB_ORIGIN;
app.use(webOrigin
  ? cors({ origin: webOrigin, credentials: true, allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token", "If-Match"] })
  : cors());
app.use(createConnectRouter());
app.use(async (_req, res, next) => {
  if (!(await databaseReady)) return res.status(503).json({ error: "Database migration failed" });
  next();
});
app.get("/api/session-policy", async (req, res) => {
  if (!(await requireUser(req, res))) return;
  try {
    res.set("Cache-Control", "no-store").json(await getPolicy(db));
  } catch (error) {
    if (!error.status) console.error("[SESSIONS] Policy unavailable:", error.message);
    res.status(error.status || 500).json({ error: error.message, code: error.code });
  }
});
app.get("/.well-known/oauth-protected-resource", (_req, res) => {
  const metadata = getProtectedResourceMetadata();
  if (!metadata) return res.sendStatus(404);
  res.set("Cache-Control", "public, max-age=300").json(metadata);
});
app.use("/.well-known/oauth-protected-resource", (req, res, next) => {
  const config = getOidcResourceConfig();
  const metadataUrl = getProtectedResourceMetadataUrl(config);
  const requestPath = new URL(req.originalUrl, "http://localhost").pathname;
  if (!config || !metadataUrl || requestPath !== new URL(metadataUrl).pathname) return next();
  res.set("Cache-Control", "public, max-age=300").json(getProtectedResourceMetadata());
});
const parseJson = express.json({ limit: "256kb" });
const parseImport = express.json({ limit: "8mb" });
const parseAiJson = express.json({ limit: "32kb" });
const parseLargeApiJson = express.json({ limit: "2mb" });
const parseHealthBatchJson = express.json({ limit: "64kb" });
const aiPaths = new Set(["/nutrition/estimate"]);

// Authenticate before allocating memory for API request bodies.
app.use("/api", async (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (req.method === "POST" && req.path.toLowerCase() === "/auth/link/google") {
    return req.is("application/json") ? parseJson(req, res, next) : next();
  }
  if (!(await requireUser(req, res))) return;
  if (requireCsrf && !(await requireCsrf(req, res))) return;
  if (!req.is("application/json")) return next();
  const route = req.path.toLowerCase().replace(/\/$/, "");
  const parser = route === "/actuals/import"
    ? parseImport
    : route === "/v1/health/observations/batch"
      ? parseHealthBatchJson
    : route === "/integrations/intervals/events" || /^\/planner\/workouts\/[^/]+$/.test(route)
      ? parseLargeApiJson
      : aiPaths.has(route) ? parseAiJson : parseJson;
  parser(req, res, next);
});
app.use("/api", (error, _req, res, next) => {
  if (error.type === "entity.too.large") return res.status(413).json({ error: "JSON body too large" });
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
  next(error);
});
app.use(createOidcRouter(db));
app.use(createAuthRouter(db));
app.use(createIntegrationRouter(db));
app.use(createPlannerRouter(db));
app.use(express.static(path.join(__dirname, 'dist'))); // Passe 'dist' an, falls dein Ordner 'build' heißt

// === ROUTES ===
// Helper: mount either a router factory (fn(db)) or a router instance
function mountRouter(maybeFactoryOrRouter, mountPath) {
  if (typeof maybeFactoryOrRouter !== 'function') {
    throw new TypeError('Router must be a function or factory');
  }

  // Express routers are callable functions with a `.stack` array.
  const isRouterInstance = Array.isArray(maybeFactoryOrRouter.stack);

  const router = isRouterInstance ? maybeFactoryOrRouter : maybeFactoryOrRouter(db);

  if (mountPath) app.use(mountPath, router);
  else app.use(router);
}

app.use("/api/coach/masterplan", createMasterplanRouter(db));
app.use("/api/training/masterplan", createMasterplanRouter(db));
app.use("/api/daily-plans", createDailyPlanRouter(db, actualsReady));
app.use("/api/exercises", createExerciseRegistryRouter(db, actualsReady));
app.use("/api/v2/sessions", require("./routes/sessionV2Routes")(db, actualsReady));
mountRouter(createHealthRouter(db));
mountRouter(createTrainingRouter(db));
mountRouter(createCoachingContextRouter(db));
mountRouter(createNutritionRouter(db));
mountRouter(createStatsRouter(db));
mountRouter(createMeasurementsRouter(db));
mountRouter(createPhotosRouter(db));
mountRouter(createCheckinRouter(db));



// === HELPER ===

// Berechnet das Gesamtvolumen (in kg) eines Gym-Trainingseintrags
function computeGymVolumeKg(gym, actualId) {
  if (!gym || !Array.isArray(gym.sets)) return null;
  if (!validSetElements(gym.sets)) {
    console.warn("Ungueltige Gym-Saetze, actuals.id:", actualId);
    return null;
  }

  let total = 0;

  for (const s of gym.sets) {
    const reps =
      typeof s.reps === "number" && !isNaN(s.reps) ? s.reps : 0;
    const load =
      typeof s.load === "number" && !isNaN(s.load) ? s.load : 0;

    total += reps * load;
  }

  return Number.isFinite(total) ? total : null;
}

function formatActual(row) {
  let data;
  let valid = true;
  try {
    data = JSON.parse(row.data);
  } catch (error) {
    console.warn("Konnte actuals.data nicht parsen, id:", row.id, error);
    data = {};
    valid = false;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    console.warn("Ungueltige actuals.data, id:", row.id);
    data = {};
    valid = false;
  }
  if (data.date !== undefined && data.date !== row.date) valid = false;
  if (data.gym && typeof data.gym === "object" && !Array.isArray(data.gym)) {
    data.gym.volume_kg = computeGymVolumeKg(data.gym, row.id);
  }
  const { mutation_revision, ...publicRow } = row;
  return { ...publicRow, data, revision: valid ? actualVersion(row) : null };
}

function rejectVersionedActual(res, data) {
  if (!isVersionedDocument(data)) return false;
  const error = upgradeRequired();
  res.status(error.status).json({ error: error.message, code: error.code });
  return true;
}

function actualsFailure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}



// === ROUTES ===

// Allowlist-Check Route
app.get("/api/me", async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return; // requireUser hat schon Status/Fehler gesendet

  // Wenn wir hier sind: Token gueltig + Email in Allowlist
  res.json({ user });
});


// ROUTE: Trainingstage holen (mit Pagination)
app.use("/api/actuals", async (_req, res, next) => {
  if (!(await actualsReady)) return res.status(503).json({ error: "Actuals storage unavailable." });
  next();
});

app.get("/api/actuals", async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const { userId } = user;

  const { from, to } = req.query;
  if ((from !== undefined && !validDate(from)) || (to !== undefined && !validDate(to)) ||
      (from !== undefined && to !== undefined && from > to)) {
    return res.status(400).json({ error: "Invalid date range" });
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const where = `user_id = ?${from !== undefined ? " AND date >= ?" : ""}${to !== undefined ? " AND date <= ?" : ""}`;
  const params = [userId, ...(from !== undefined ? [from] : []), ...(to !== undefined ? [to] : [])];

  try {
    const { total, rows } = await withLegacySnapshot(db, userId, ["actual"], from, to, async (conn) => {
      const [count] = await all(conn, `SELECT COUNT(*) AS cnt FROM actuals WHERE ${where}`, params);
      const rows = await all(conn, `SELECT * FROM actuals WHERE ${where} ORDER BY date DESC, id ASC LIMIT ? OFFSET ?`,
        [...params, limit, offset]);
      return { total: count.cnt, rows };
    });
    const items = rows.map(formatActual);
    const nextOffset = offset + items.length;
    const hasMore = nextOffset < total;
    return res.json({ items, actuals_write_version: 2,
      pagination: { limit, offset, total, hasMore, nextOffset: hasMore ? nextOffset : null } });
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ error: error.message, code: error.code });
    console.error("DB-Fehler in /api/actuals:", error.message);
    return res.status(500).json({ error: "Could not load actuals." });
  }
});

app.get("/api/actuals/:id", async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  db.get("SELECT * FROM actuals WHERE id = ? AND user_id = ?", [req.params.id, user.userId],
    (error, row) => {
      if (error) return res.status(500).json({ error: error.message });
      if (!row) return res.status(404).json({ error: "Entry not found" });
      const item = formatActual(row);
      if (rejectVersionedActual(res, item.data)) return;
      res.json({ item });
    });
});


// ROUTE: Einen neuen Trainingstag speichern
app.post('/api/actuals', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const { userId } = user;
  const dailyActuals = req.body;

  if (!dailyActuals || !dailyActuals.date) {
    return res.status(400).json({ error: 'Ungueltige Daten. Ein Datum ist erforderlich.' });
  }
  if (rejectVersionedActual(res, dailyActuals)) return;
  if (dailyActuals.gym != null && Object.hasOwn(dailyActuals.gym, "sets") &&
      (!Array.isArray(dailyActuals.gym.sets) || !validSetElements(dailyActuals.gym.sets))) {
    return res.status(400).json({ error: "Gym sets must be an array of objects." });
  }
  try {
    validateChanged(dailyActuals, undefined, actualRules, true);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    throw error;
  }

  const data = JSON.stringify(dailyActuals);
  const sql = `INSERT INTO actuals (date, data, user_id)
    SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM actuals WHERE user_id = ? AND date = ?)`;
  const params = [dailyActuals.date, data, userId, userId, dailyActuals.date];

  try {
    const saved = await transaction(db, async (conn) => {
      await assertNewDayFormat(conn, dailyActuals.date, "legacy");
      const result = await run(conn, sql, params);
      if (!result.changes) return null;
      const [row] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [result.lastID]);
      return row;
    });
    if (!saved) return res.status(409).json({ error: "Ein Eintrag fuer diesen Tag existiert bereits." });
    return res.status(201).json({ message: 'Erfolgreich gespeichert!', id: saved.id, revision: actualVersion(saved) });
  } catch (error) {
    error = asUpgradeError(error);
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("Actuals creation failed:", error.message);
    return res.status(500).json({ error: "Actuals creation failed." });
  }
});


// === IMPORT: Backup einspielen (merge/replace, ohne UNIQUE-Index) ===
app.post('/api/actuals/import', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const { mode = 'merge', items, expected, preview = false } = req.body || {};

  if (!Array.isArray(items) || items.length === 0 || items.length > 10_000) {
    return res.status(400).json({ error: 'Der Import erlaubt 1 bis 10.000 Eintraege.' });
  }
  if (!['merge', 'replace'].includes(mode)) {
    return res.status(400).json({ error: 'Mode muss merge oder replace sein.' });
  }
  if (typeof preview !== "boolean") {
    return res.status(400).json({ error: "Preview must be a boolean." });
  }

  const normalized = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return res.status(400).json({ error: "Every imported entry must contain a date and an object." });
    }
    const data = Object.hasOwn(item, "data") ? item.data : item;
    const date = data?.date || item?.date;
    if (typeof date !== 'string' || !date || !data || typeof data !== 'object' || Array.isArray(data)) {
      return res.status(400).json({ error: "Every imported entry must contain a date and an object." });
    }
    const { user_id, userId, ...actuals } = data;
    const json = JSON.stringify(actuals);
    if (Buffer.byteLength(json) > 256 * 1024) {
      return res.status(413).json({ error: "A training entry exceeds 256 KiB" });
    }
    normalized.push({ date, data: json });
  }

  if (normalized.length === 0) {
    return res.status(400).json({ error: 'Keine gueltigen Eintraege mit date gefunden.' });
  }
  if (new Set(normalized.map((item) => item.date)).size !== normalized.length) {
    return res.status(400).json({ error: "Import contains duplicate dates." });
  }

  try {
    const database = db.filename === ":memory:" || !db.filename ? db : db.filename;
    const counts = await importActuals(database, user.userId, mode, normalized, expected, preview);
    if (preview) return res.json(counts);
    res.json({ message: 'Import abgeschlossen', ...counts });
  } catch (error) {
    error = asUpgradeError(error);
    console.error('Actuals-Import fehlgeschlagen:', error.message);
    if ([400, 409, 413, 428, 503].includes(error.status)) {
      return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    res.status(500).json({ error: 'Import fehlgeschlagen.' });
  }
});

app.patch("/api/actuals/by-date/:date", async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  if (!validDate(req.params.date)) return res.status(400).json({ error: "Invalid date" });
  const match = req.get("If-Match");
  if (match === undefined) return res.status(428).json({ error: "An actuals revision is required; reload the entry." });
  if (!/^"(?:0|[a-f0-9]{64})"$/.test(match)) return res.status(400).json({ error: "Invalid actuals revision." });
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some((key) => !["changes", "append"].includes(key))) {
    return res.status(400).json({ error: "Invalid actuals update." });
  }
  try {
    return res.json(await patchDay(db, user.userId, req.params.date, body.changes,
      body.append === undefined ? false : body.append, match.slice(1, -1)));
  } catch (error) {
    error = asUpgradeError(error);
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("Actuals update failed:", error.message);
    return res.status(500).json({ error: "Actuals update failed." });
  }
});

app.patch("/api/actuals/:id/sets", async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const match = req.get("If-Match");
  if (match === undefined) return res.status(428).json({ error: "An actuals revision is required; reload the entry." });
  if (!/^"[a-f0-9]{64}"$/.test(match)) return res.status(400).json({ error: "Invalid actuals revision." });
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      Object.keys(req.body).some((key) => key !== "operations")) {
    return res.status(400).json({ error: "Expected explicit set operations." });
  }
  try {
    return res.json(await updateSets(db, user.userId, req.params.id, match.slice(1, -1), req.body.operations));
  } catch (error) {
    error = asUpgradeError(error);
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("Set update failed:", error.message);
    return res.status(500).json({ error: "Set update failed." });
  }
});

app.put('/api/actuals/:id', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const { userId } = user;
  const dailyActuals = req.body;
  const { id } = req.params;

  if (!dailyActuals || !dailyActuals.date) {
    return res.status(400).json({ error: 'Ungueltige Daten.' });
  }
  if (rejectVersionedActual(res, dailyActuals)) return;

  const match = req.get("If-Match");
  if (match === undefined) return res.status(428).json({ error: "An actuals revision is required; reload the entry." });
  if (!/^"[a-f0-9]{64}"$/.test(match)) {
    return res.status(400).json({ error: "Invalid actuals revision." });
  }
  try {
    const saved = await transaction(db, async (conn) => {
    const [row] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ? AND user_id = ?", [id, userId]);
    if (!row) throw actualsFailure(404, 'Eintrag nicht gefunden.');
    assertLegacyCutoverWrite(row.date);
    assertLegacyCutoverWrite(dailyActuals.date);
    if (dailyActuals.date !== row.date) await assertNewDayFormat(conn, dailyActuals.date, "legacy");
    if (match !== `"${actualVersion(row)}"`) {
      throw actualsFailure(409, "Der Eintrag wurde zwischenzeitlich geaendert.");
    }
    let previous;
    try { previous = JSON.parse(row.data); }
    catch { throw actualsFailure(409, "Stored training entry is invalid; it was not changed."); }
    if (!previous || typeof previous !== "object" || Array.isArray(previous) ||
        (previous.date !== undefined && previous.date !== row.date)) {
      throw actualsFailure(409, "Stored training entry is invalid; it was not changed.");
    }
    if (isVersionedDocument(previous)) throw upgradeRequired();
    for (const field of ["gym", "ride", "nutrition", "supps", "body"]) {
      if (previous[field] != null && (typeof previous[field] !== "object" || Array.isArray(previous[field])) &&
          dailyActuals[field] != null && typeof dailyActuals[field] === "object" && !Array.isArray(dailyActuals[field])) {
        throw actualsFailure(409, `Stored ${field} data is incompatible; it was not changed.`);
      }
    }
    if (previous.gym?.feels != null &&
        (typeof previous.gym.feels !== "object" || Array.isArray(previous.gym.feels)) &&
        dailyActuals.gym?.feels != null && typeof dailyActuals.gym.feels === "object" &&
        !Array.isArray(dailyActuals.gym.feels)) {
      throw actualsFailure(409, "Stored gym feelings are incompatible; they were not changed.");
    }
    validateChanged(dailyActuals, { ...previous, date: row.date }, actualRules, true);
    assertRetainedFields(previous, dailyActuals);
    if (!isDeepStrictEqual(previous.gym?.sets ?? [], dailyActuals.gym?.sets ?? [])) {
      throw actualsFailure(409, "Gym sets require explicit revision-checked set operations.");
    }
    const data = JSON.stringify(dailyActuals);
    const sql = `UPDATE actuals SET data = ?, date = ? WHERE id = ? AND user_id = ?
      AND (? = date OR NOT EXISTS (SELECT 1 FROM actuals AS other WHERE other.user_id = ? AND other.date = ? AND other.id <> ?))
      AND date = ? AND mutation_revision = ?`;
    const params = [data, dailyActuals.date, id, userId, dailyActuals.date, userId, dailyActuals.date, id,
      row.date, row.mutation_revision];
    const result = await run(conn, sql, params);
    if (!result.changes) throw actualsFailure(409, "Der Eintrag wurde geaendert oder ein Eintrag fuer diesen Tag existiert bereits.");
    const [updated] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [id]);
    return updated;
    });
    return res.json({ message: 'Erfolgreich aktualisiert!', changes: 1, revision: actualVersion(saved) });
  } catch (error) {
    error = asUpgradeError(error);
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("Actuals update failed:", error.message);
    return res.status(500).json({ error: "Actuals update failed." });
  }
});


// ROUTE: Einen Trainingstag loeschen
app.delete('/api/actuals/:id', async (req, res) => {
  const user = await requireUser(req, res);
  if (!user) return;
  const { userId } = user;
  const { id } = req.params;

  const match = req.get("If-Match");
  if (match === undefined) return res.status(428).json({ error: "An actuals revision is required; reload the entry." });
  if (!/^"[a-f0-9]{64}"$/.test(match)) {
    return res.status(400).json({ error: "Invalid actuals revision." });
  }
  try {
    await transaction(db, async (conn) => {
    const [row] = await all(conn, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = ? AND user_id = ?", [id, userId]);
    if (!row) throw actualsFailure(404, 'Eintrag nicht gefunden.');
    assertLegacyCutoverWrite(row.date);
    if (isVersionedDocument(formatActual(row).data)) throw upgradeRequired();
    if (match !== `"${actualVersion(row)}"`) {
      throw actualsFailure(409, "Der Eintrag wurde zwischenzeitlich geaendert.");
    }
    const result = await run(conn, "DELETE FROM actuals WHERE id = ? AND user_id = ? AND date = ? AND mutation_revision = ?",
      [id, userId, row.date, row.mutation_revision]);
    if (!result.changes) throw actualsFailure(409, "Eintrag wurde geaendert oder nicht gefunden.");
    });
    return res.json({ message: 'Erfolgreich geloescht!', id: Number(id) });
  } catch (error) {
    error = asUpgradeError(error);
    if (error.status) return res.status(error.status).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
    console.error("Actuals deletion failed:", error.message);
    return res.status(500).json({ error: "Actuals deletion failed." });
  }
});




// Lädt die Plan-Varianten beim Serverstart
loadAllPlans();

// Liefert die statischen Dateien (CSS, JS, Bilder) des React-Builds aus
app.use(express.static(path.join(__dirname, '..', 'daily-tracker', 'dist')));

// Catch-All-Route: Leitet alle übrigen Anfragen an die React-App weiter.
// Das ist entscheidend, damit Client-Side-Routing (z.B. bei einem Reload auf /progress) funktioniert.
app.get(/^(?!\/api).*/, (req, res) => {
  res.redirect('http://localhost:5173');
});

// Server starten
app.listen(PORT, () => {
  console.log(`🚀 Server läuft auf http://localhost:${PORT}`);
});

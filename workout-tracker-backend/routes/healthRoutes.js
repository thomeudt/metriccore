const express = require("express");
const { requireUser } = require("../config/auth");
const {
  initialize,
  status,
  consent,
  preferences,
  batch,
  observations,
  deleteProvider,
  dailySummary,
  validProvider,
} = require("../services/healthObservationStore");

function exactKeys(body, keys) {
  return body && typeof body === "object" && !Array.isArray(body) &&
    Object.keys(body).every((key) => keys.includes(key));
}

module.exports = function createHealthRouter(db) {
  const router = express.Router();
  const ready = initialize(db).catch((error) => {
    console.error("[HEALTH] Initialization failed:", error.message);
    return null;
  });

  async function current(req, res) {
    if (!(await ready)) {
      res.status(503).json({ error: "Health observation storage unavailable" });
      return null;
    }
    const user = await requireUser(req, res);
    if (!user) return null;
    const scope = ["GET", "HEAD"].includes(req.method) ? "health:read" : "health:write";
    if (user.authMethod !== "oidc_browser" &&
        (user.authMethod !== "oidc_access_token" ||
         !Array.isArray(user.scopes) || !user.scopes.includes(scope))) {
      res.status(403).json({ error: "Forbidden" });
      return null;
    }
    return user;
  }

  router.get("/api/v1/health/status", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    const provider = typeof req.query.provider === "string" ? req.query.provider : "apple_health";
    if (!validProvider(provider)) return res.status(400).json({ error: "Invalid provider" });
    try {
      res.set("Cache-Control", "no-store").json(await status(db, user.userId, provider));
    } catch (error) {
      console.error("[HEALTH] Status failed:", error.message);
      res.status(500).json({ error: "Could not load health status" });
    }
  });

  router.put("/api/v1/health/consent", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    if (!exactKeys(req.body, ["provider", "upload_enabled", "coaching_share_enabled"])) {
      return res.status(400).json({ error: "Invalid consent payload" });
    }
    const provider = req.body.provider;
    if (!validProvider(provider) ||
        (req.body.upload_enabled !== undefined && typeof req.body.upload_enabled !== "boolean") ||
        (req.body.coaching_share_enabled !== undefined && typeof req.body.coaching_share_enabled !== "boolean")) {
      return res.status(400).json({ error: "Invalid consent payload" });
    }
    try {
      res.set("Cache-Control", "no-store").json(await consent(db, user.userId, provider, req.body));
    } catch (error) {
      console.error("[HEALTH] Consent failed:", error.message);
      res.status(500).json({ error: "Could not update health consent" });
    }
  });

  async function healthPreferences(req, res) {
    const user = await current(req, res);
    if (!user) return;
    if (req.method === "PUT" && req.body === undefined) {
      return res.status(400).json({ error: "Invalid individual sleep goal" });
    }
    try {
      res.set("Cache-Control", "no-store").json(
        await preferences(db, user.userId, req.method === "PUT" ? req.body : undefined),
      );
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error("[HEALTH] Preferences failed");
      res.status(500).json({ error: "Could not save health preferences" });
    }
  }
  router.get("/api/v1/health/preferences", healthPreferences);
  router.put("/api/v1/health/preferences", healthPreferences);

  router.post("/api/v1/health/observations/batch", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    if (typeof req.body?.provider !== "string" || !validProvider(req.body.provider)) {
      return res.status(400).json({ error: "Invalid provider", code: "INVALID_PROVIDER" });
    }
    try {
      res.set("Cache-Control", "no-store").json(
        await batch(db, user.userId, req.body.provider, req.body),
      );
    } catch (error) {
      if (error.status) {
        return res.status(error.status).json({
          error: error.message,
          code: error.code,
          ...(error.external_id ? { external_id: error.external_id } : {}),
        });
      }
      console.error("[HEALTH] Batch failed:", error.message);
      res.status(500).json({ error: "Health batch could not be committed" });
    }
  });

  router.get("/api/v1/health/observations", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    const provider = typeof req.query.provider === "string" ? req.query.provider : "apple_health";
    if (!validProvider(provider)) return res.status(400).json({ error: "Invalid provider" });
    try {
      res.set("Cache-Control", "no-store").json(
        await observations(db, user.userId, provider, req.query),
      );
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  router.get("/api/v1/health/daily-summary", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    const provider = typeof req.query.provider === "string" ? req.query.provider : "apple_health";
    if (!validProvider(provider)) return res.status(400).json({ error: "Invalid provider" });
    const from = req.query.from;
    const to = req.query.to;
    const timezone = req.query.timezone;
    if (typeof from !== "string" || typeof to !== "string" || typeof timezone !== "string") {
      return res.status(400).json({ error: "from, to and timezone are required" });
    }
    try {
      res.set("Cache-Control", "no-store").json(
        await dailySummary(db, user.userId, provider, { from, to, timezone }),
      );
    } catch (error) {
      res.status(error.status || 400).json({ error: error.message });
    }
  });

  router.delete("/api/v1/health/providers/:provider", async (req, res) => {
    const user = await current(req, res);
    if (!user) return;
    const provider = req.params.provider;
    if (!validProvider(provider)) return res.status(400).json({ error: "Invalid provider" });
    try {
      res.set("Cache-Control", "no-store").json(
        await deleteProvider(db, user.userId, provider, req.body),
      );
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
      console.error("[HEALTH] Provider deletion failed:", error.message);
      res.status(500).json({ error: "Provider data could not be deleted" });
    }
  });

  return router;
};

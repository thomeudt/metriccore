const express = require("express");
const createRateLimiter = require("../services/rateLimiter");
const {
  getOidcResourceConfig,
  getProtectedResourceMetadataUrl,
  verifyConnectAccessToken,
} = require("../services/oidcAccessToken");

const CONNECT_SCOPES = ["openid", "profile", "groups", "offline_access", "health:read", "health:write"];

function serverName() {
  return process.env.METRICCORE_CONNECT_SERVER_NAME?.trim() || "MetricCore";
}

function createConnectRouter() {
  const router = express.Router();
  const limit = createRateLimiter({ limit: 30 });
  router.use(["/.well-known/metriccore-connect", "/api/v1/connect/status"],
    (_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    }, limit);

  router.get("/.well-known/metriccore-connect", (_req, res) => {
    const config = getOidcResourceConfig();
    const clientId = process.env.METRICCORE_CONNECT_CLIENT_ID?.trim();
    if (!config || !clientId || clientId === config.clientId) {
      return res.status(503).json({
        service: "metriccore",
        error: "MetricCore Connect is not configured.",
        code: "connect_not_configured",
      });
    }
    return res.set("Cache-Control", "public, max-age=300").json({
      schema_version: "1.0",
      service: "metriccore",
      name: serverName(),
      server_url: new URL(config.audience).origin,
      issuer: config.issuer,
      client_id: clientId,
      resource: config.audience,
      scopes: CONNECT_SCOPES,
    });
  });

  router.get("/api/v1/connect/status", async (req, res) => {
    const authorization = req.get("Authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    const code = await verifyConnectAccessToken(token);
    if (code === "invalid_token") {
      const metadataUrl = getProtectedResourceMetadataUrl();
      if (metadataUrl) res.set("WWW-Authenticate", `Bearer resource_metadata="${metadataUrl}"`);
      return res.status(401).json({ error: "Unauthorized", code });
    }
    if (code) {
      return res.status(403).json({
        error: code === "account_not_allowed" ? "Account is not allowed." : "Required health scopes are missing.",
        code,
      });
    }
    return res.json({ schema_version: "1.0", connected: true, server_name: serverName() });
  });
  return router;
}

module.exports = createConnectRouter;

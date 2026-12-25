const express = require("express");
const { authenticateGoogleToken } = require("../config/auth");
const { linkExternalIdentity } = require("../services/identityStore");
const createRateLimiter = require("../services/rateLimiter");
const {
  destroyBrowserSession,
  getBrowserSession,
  verifyCsrfToken,
} = require("../services/browserSession");

function createAuthRouter(db) {
  const router = express.Router();
  router.use(["/auth", "/api/auth"], createRateLimiter({ limit: 30 }));

  router.get("/auth/session", async (req, res) => {
    try {
      const session = await getBrowserSession(db, req);
      res.set("Cache-Control", "no-store").json({
        user: session?.user || null,
        csrfToken: session?.csrfToken || null,
      });
    } catch (error) {
      console.error("[AUTH] Could not load browser session:", error.message);
      res.status(500).json({ error: "Could not load browser session" });
    }
  });

  router.post("/auth/logout", async (req, res) => {
    try {
      const session = await getBrowserSession(db, req);
      if (session && !verifyCsrfToken(session, req.get("X-CSRF-Token"))) {
        return res.status(403).json({ error: "CSRF token is missing or invalid" });
      }
      await destroyBrowserSession(db, req, res);
      res.set("Cache-Control", "no-store").json({ loggedOut: true });
    } catch (error) {
      console.error("[AUTH] Could not end browser session:", error.message);
      res.status(500).json({ error: "Could not end browser session" });
    }
  });

  router.post("/api/auth/link/google", async (req, res) => {
    try {
      const session = await getBrowserSession(db, req);
      if (!session) return res.status(401).json({ error: "An OIDC browser session is required" });
      if (!verifyCsrfToken(session, req.get("X-CSRF-Token"))) {
        return res.status(403).json({ error: "CSRF token is missing or invalid" });
      }
      const authorization = req.get("Authorization") || "";
      if (!authorization.startsWith("Bearer ")) {
        return res.status(401).json({ error: "A Google credential is required to link accounts" });
      }
      const google = await authenticateGoogleToken(authorization.slice(7).trim());
      if (!google) return res.status(401).json({ error: "Google credential is invalid or not allowlisted" });
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
          Object.keys(req.body).some((key) =>
            !["discardMasterplanSha256"].includes(key)) ||
          (req.body.discardMasterplanSha256 !== undefined &&
            (typeof req.body.discardMasterplanSha256 !== "string" ||
              !/^[a-f0-9]{64}$/.test(req.body.discardMasterplanSha256)))) {
        return res.status(400).json({ error: "Account linking request is invalid" });
      }
      const result = await linkExternalIdentity(db, {
        userId: session.user.userId,
        issuer: google.payload.iss,
        subject: google.payload.sub,
        oidcIssuer: session.user.identity.issuer,
        oidcSubject: session.user.identity.subject,
        discardMasterplanSha256: req.body.discardMasterplanSha256,
      });
      res.json({
        linked: result.linked,
        identity: { issuer: google.payload.iss, subject: google.payload.sub },
        userId: result.userId,
      });
    } catch (error) {
      if (["LINK_DATA_MIGRATION_REQUIRED", "OIDC_IDENTITY_MISMATCH"].includes(error.code)) {
        return res.status(409).json({
          error: error.code === "OIDC_IDENTITY_MISMATCH"
            ? "The current OIDC identity is not mapped to this account."
            : "This account has data that must be migrated explicitly before linking. No data was changed.",
        });
      }
      console.error("[AUTH] Account linking failed:", error.message);
      res.status(500).json({ error: "Could not link accounts" });
    }
  });

  return router;
}

module.exports = createAuthRouter;

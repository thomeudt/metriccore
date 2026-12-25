const crypto = require("node:crypto");
const { resolveOrCreateIdentity } = require("./identityStore");
const { createBrowserSession, getSessionSecret, setOidcFlowCookie } = require("./browserSession");
const createRateLimiter = require("./rateLimiter");
const {
  getOidcResourceConfig,
  getDiscovery,
  getUserRole,
  verifyOidcIdToken,
} = require("./oidcAccessToken");

const FLOW_MAX_AGE_SECONDS = 600;

function requireSecureEndpoint(endpoint, description) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" &&
      !(url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
    throw new Error(`${description} must use HTTPS`);
  }
  return url;
}

function getOidcBrowserConfig(env = process.env) {
  const resourceConfig = getOidcResourceConfig(env);
  const clientId = env.METRICCORE_OIDC_CLIENT_ID;
  const redirectUri = env.METRICCORE_OIDC_REDIRECT_URI;
  const webOrigin = env.METRICCORE_WEB_ORIGIN;
  const sessionSecret = getSessionSecret(env);
  if (!resourceConfig || !clientId || resourceConfig.audience === clientId ||
      !redirectUri || !sessionSecret) return null;
  try {
    const callback = new URL(redirectUri);
    if (callback.protocol !== "https:" &&
        !(callback.hostname === "localhost" || callback.hostname === "127.0.0.1")) return null;
    if (webOrigin) {
      const app = new URL(webOrigin);
      if (app.protocol !== "https:" &&
          !(app.hostname === "localhost" || app.hostname === "127.0.0.1")) return null;
    }
  } catch {
    return null;
  }
  return {
    ...resourceConfig,
    clientId,
    clientSecret: env.METRICCORE_OIDC_CLIENT_SECRET || "",
    redirectUri,
    webOrigin: webOrigin || new URL(redirectUri).origin,
    sessionSecret,
  };
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createOidcRouter(db) {
  const router = require("express").Router();
  router.use("/auth", createRateLimiter({ limit: 30 }));

  router.get("/auth/config", (_req, res) => {
    res.set("Cache-Control", "no-store").json({
      oidcEnabled: Boolean(getOidcBrowserConfig()),
      googleEnabled: process.env.GOOGLE_AUTH_ENABLED !== "false" && Boolean(process.env.GOOGLE_CLIENT_ID),
    });
  });

  router.get("/auth/oidc/login", async (req, res) => {
    const config = getOidcBrowserConfig();
    if (!config) return res.status(503).send("OIDC browser login is not configured.");
    try {
      const metadata = await getDiscovery(config);
      if (!metadata.authorization_endpoint) return res.status(503).send("OIDC provider is not ready.");
      const authorizationEndpoint = requireSecureEndpoint(metadata.authorization_endpoint, "Authorization endpoint");
      const state = crypto.randomBytes(32).toString("base64url");
      const nonce = crypto.randomBytes(32).toString("base64url");
      const codeVerifier = crypto.randomBytes(48).toString("base64url");
      const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
      const now = Math.floor(Date.now() / 1000);
      setOidcFlowCookie(req, res, { state, nonce, codeVerifier, issuedAt: now }, config.sessionSecret);
      const authorization = authorizationEndpoint;
      authorization.searchParams.set("client_id", config.clientId);
      authorization.searchParams.set("response_type", "code");
      authorization.searchParams.set("redirect_uri", config.redirectUri);
      authorization.searchParams.set("scope", "openid profile email groups");
      authorization.searchParams.set("state", state);
      authorization.searchParams.set("nonce", nonce);
      authorization.searchParams.set("code_challenge", codeChallenge);
      authorization.searchParams.set("code_challenge_method", "S256");
      res.redirect(302, authorization.toString());
    } catch (error) {
      console.error("[OIDC] Could not start browser login:", error.message);
      res.status(503).send("OIDC login could not be started.");
    }
  });

  router.get("/auth/oidc/callback", async (req, res) => {
    const config = getOidcBrowserConfig();
    if (!config) return res.status(503).send("OIDC browser login is not configured.");
    const { consumeOidcFlowCookie } = require("./browserSession");
    const flow = consumeOidcFlowCookie(req, res, config.sessionSecret);
    const now = Math.floor(Date.now() / 1000);
    if (!flow || !safeEqual(req.query.state, flow.state) ||
        !Number.isSafeInteger(flow.issuedAt) ||
        flow.issuedAt > now + 5 || now - flow.issuedAt > FLOW_MAX_AGE_SECONDS ||
        typeof flow.codeVerifier !== "string" || typeof flow.nonce !== "string") {
      return res.status(400).send("OIDC login state is invalid or expired.");
    }
    if (typeof req.query.code !== "string" || req.query.code.length > 4096) {
      return res.status(400).send("OIDC authorization code is missing.");
    }
    try {
      const metadata = await getDiscovery(config);
      if (!metadata.token_endpoint) throw new Error("OIDC token endpoint is missing");
      const tokenEndpoint = requireSecureEndpoint(metadata.token_endpoint, "Token endpoint");
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code: req.query.code,
        redirect_uri: config.redirectUri,
        code_verifier: flow.codeVerifier,
      });
      const authMethods = metadata.token_endpoint_auth_methods_supported || ["client_secret_basic"];
      const headers = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
      if (config.clientSecret) {
        if (authMethods.includes("client_secret_post")) {
          form.set("client_id", config.clientId);
          form.set("client_secret", config.clientSecret);
        } else if (authMethods.includes("client_secret_basic")) {
          headers.Authorization = `Basic ${Buffer.from(
            `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`,
          ).toString("base64")}`;
        } else {
          throw new Error("OIDC provider does not support configured client authentication");
        }
      } else {
        form.set("client_id", config.clientId);
      }
      const tokenResponse = await fetch(tokenEndpoint, {
        method: "POST",
        headers,
        body: form,
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      if (!tokenResponse.ok) throw new Error("OIDC code exchange was rejected");
      const tokens = await tokenResponse.json();
      const claims = await verifyOidcIdToken(tokens.id_token, config, flow.nonce);
      if (!claims) {
        console.warn(
          "[OIDC] ID token rejected; check issuer, client audience, nonce, token validity, signing key, and allowed groups",
        );
        return res.status(401).send("OIDC identity verification failed.");
      }
      const identity = await resolveOrCreateIdentity(db, {
        issuer: claims.iss,
        subject: claims.sub,
        role: getUserRole(claims, config),
      });
      const profile = {
        name: typeof claims.name === "string" ? claims.name.slice(0, 200) : "",
        email: typeof claims.email === "string" ? claims.email.slice(0, 320) : "",
        picture: typeof claims.picture === "string" ? claims.picture.slice(0, 2048) : "",
      };
      await createBrowserSession(db, req, res, {
        userId: identity.userId,
        issuer: claims.iss,
        subject: claims.sub,
      }, profile, { secret: config.sessionSecret });
      res.redirect(303, config.webOrigin);
    } catch (error) {
      console.error("[OIDC] Browser login failed:", error.message);
      res.status(401).send("OIDC login failed.");
    }
  });

  return router;
}

module.exports = { createOidcRouter, getOidcBrowserConfig, FLOW_MAX_AGE_SECONDS };

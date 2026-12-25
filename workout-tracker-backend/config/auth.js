// config/auth.js
const { OAuth2Client } = require("google-auth-library");
const { resolveOrCreateIdentity } = require("../services/identityStore");
const {
  getOidcResourceConfig,
  getProtectedResourceMetadataUrl,
  verifyOidcAccessToken,
} = require("../services/oidcAccessToken");
const { getBrowserSession, verifyCsrfToken } = require("../services/browserSession");
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const oauthClient = GOOGLE_CLIENT_ID ? new OAuth2Client(GOOGLE_CLIENT_ID) : null;
const GOOGLE_AUTH_ENABLED = process.env.GOOGLE_AUTH_ENABLED !== "false";


// Erwartet eine ENV-Variable wie:
// ALLOWED_GOOGLE_EMAILS=athlete@example.com,another@example.com
const ALLOWED_GOOGLE_EMAILS = new Set(
  (process.env.ALLOWED_GOOGLE_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

// Wenn du in DEV alles erlauben willst, ALLOW_ALL_IN_DEV=true setzen.
// Sonst ist die Allowlist strikt.
const ALLOW_ALL_IN_DEV = process.env.ALLOW_ALL_IN_DEV === "true";

function isEmailAllowed(email) {
  const normalized = (email || "").toLowerCase();

  if (!normalized) return false;

  if (ALLOWED_GOOGLE_EMAILS.size === 0) {
    // Verhalten waehlen:
    // a) alles erlauben, wenn nichts konfiguriert (DEV freundlich):
    if (ALLOW_ALL_IN_DEV) return true;

    // b) oder strikt: niemand ist erlaubt, wenn keine Liste gesetzt ist:
    return false;
  }

  return ALLOWED_GOOGLE_EMAILS.has(normalized);
}


async function verifyGoogleToken(idToken) {
  if (!oauthClient || !GOOGLE_CLIENT_ID) return null;
  try {
    const ticket = await oauthClient.verifyIdToken({
      idToken,
      audience: GOOGLE_CLIENT_ID,
    });
    return ticket.getPayload() || null;
  } catch (err) {
    console.error("Google Token Verifikation fehlgeschlagen:", err.message);
    return null;
  }
}

async function authenticateGoogleToken(idToken) {
  if (!GOOGLE_AUTH_ENABLED) return null;
  const payload = await verifyGoogleToken(idToken);
  if (!payload?.sub || !payload.iss) return null;
  const email = (payload.email || "").toLowerCase();
  if (!isEmailAllowed(email)) return null;
  return { payload, email };
}

async function getUserFromReq(req) {
  const authHeader =
    req.headers["authorization"] || req.headers["Authorization"];
  if (!authHeader) {
    if (process.env.METRICCORE_OIDC_DIAGNOSTICS === "true" &&
        (req.originalUrl || "").startsWith("/api/")) {
      console.warn("[AUTH] No Authorization header on API request");
    }
    try {
      const db = require("../db/connection");
      const session = await getBrowserSession(db, req);
      if (!session) return null;
      req.browserSession = session;
      req.authSource = "browser_session";
      return session.user;
    } catch (error) {
      console.error("[AUTH] Browser session lookup failed:", error.message);
      return null;
    }
  }
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.substring("Bearer ".length).trim();

  if (getOidcResourceConfig()) {
    const db = require("../db/connection");
    const oidcUser = await verifyOidcAccessToken(
      token, db, req.method, req.originalUrl || req.path,
    );
    if (oidcUser) {
      return oidcUser;
    }
  }

  if (!GOOGLE_AUTH_ENABLED) return null;
  const verifiedGoogle = await authenticateGoogleToken(token);
  if (!verifiedGoogle) {
    return null;
  }
  const { payload, email } = verifiedGoogle;

  if (!payload.iss) return null;
  let identity;
  try {
    const db = require("../db/connection");
    identity = await resolveOrCreateIdentity(db, {
      issuer: payload.iss,
      subject: payload.sub,
      legacyUserId: `google_${payload.sub}`,
    });
  } catch (error) {
    console.error("[AUTH] Identity mapping failed:", error.message);
    return null;
  }

  return {
    userId: identity.userId,
    role: identity.role,
    identity: { issuer: payload.iss, subject: payload.sub },
    authMethod: "google",
    payload,
  };
}

async function requireCsrf(req, res) {
  if (req.authSource !== "browser_session") return true;
  const supplied = req.get("X-CSRF-Token");
  if (verifyCsrfToken(req.browserSession, supplied)) return true;
  res.status(403).json({ error: "CSRF token is missing or invalid" });
  return false;
}

const authenticatedUser = Symbol("authenticatedUser");

async function requireUser(req, res) {
  if (req[authenticatedUser]) return req[authenticatedUser];
  const user = await getUserFromReq(req);
  if (!user) {
    const metadataUrl = getProtectedResourceMetadataUrl();
    if (metadataUrl) {
      res.set("WWW-Authenticate", `Bearer resource_metadata="${metadataUrl}"`);
    }
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  req[authenticatedUser] = user;
  return user;
}

module.exports = {
  verifyGoogleToken,
  authenticateGoogleToken,
  getUserFromReq,
  requireUser,
  requireCsrf,
};

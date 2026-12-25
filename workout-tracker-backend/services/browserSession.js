const crypto = require("node:crypto");

const SESSION_COOKIE = "metriccore_session";
const OIDC_FLOW_COOKIE = "metriccore_oidc_flow";
const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
  });
}

function getSessionSecret(env = process.env) {
  const secret = env.METRICCORE_SESSION_SECRET;
  return typeof secret === "string" && Buffer.byteLength(secret) >= 32 ? secret : null;
}

function cookieOptions(req, maxAge) {
  const sameSite = process.env.METRICCORE_COOKIE_SAMESITE === "None" ? "None" : "Lax";
  const secure = sameSite === "None" || process.env.NODE_ENV === "production" || req.secure ||
    req.get("x-forwarded-proto") === "https";
  return `Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function deriveKey(secret, purpose) {
  return crypto.createHash("sha256").update(`${purpose}\0${secret}`).digest();
}

function encryptCookie(value, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(secret, "cookie"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

function decryptCookie(value, secret) {
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length < 29) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm",
      deriveKey(secret, "cookie"), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString("utf8"));
  } catch {
    return null;
  }
}

async function ensureSessionSchema(db) {
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE IF NOT EXISTS browser_sessions (
      session_hash TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      issuer TEXT NOT NULL,
      subject TEXT NOT NULL,
      profile_json TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS browser_sessions_expiry_idx ON browser_sessions(expires_at);
  `, (error) => error ? reject(error) : resolve()));
}

async function createBrowserSession(db, req, res, identity, profile, {
  secret = getSessionSecret(),
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  if (!secret) throw new Error("METRICCORE_SESSION_SECRET must be configured with at least 32 bytes");
  await ensureSessionSchema(db);
  const sessionId = crypto.randomBytes(32).toString("base64url");
  const sessionHash = crypto.createHash("sha256").update(sessionId).digest("hex");
  const expiresAt = nowSeconds + SESSION_MAX_AGE_SECONDS;
  await run(db, "DELETE FROM browser_sessions WHERE expires_at <= ?", [nowSeconds]);
  await run(db, `
    INSERT INTO browser_sessions (session_hash, user_id, issuer, subject, profile_json, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [sessionHash, identity.userId, identity.issuer, identity.subject, JSON.stringify(profile), expiresAt]);
  res.append("Set-Cookie", `${SESSION_COOKIE}=${sessionId}; ${cookieOptions(req, SESSION_MAX_AGE_SECONDS)}`);
}

async function getBrowserSession(db, req, {
  secret = getSessionSecret(),
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  const sessionId = readCookie(req, SESSION_COOKIE);
  if (!secret || !sessionId || !/^[A-Za-z0-9_-]{40,64}$/.test(sessionId)) return null;
  await ensureSessionSchema(db);
  const sessionHash = crypto.createHash("sha256").update(sessionId).digest("hex");
  const row = await get(db, `
    SELECT sessions.user_id AS userId, sessions.issuer, sessions.subject,
      sessions.profile_json AS profileJson, sessions.expires_at AS expiresAt,
      users.role AS role
    FROM browser_sessions AS sessions
    JOIN users ON users.user_id = sessions.user_id
    WHERE sessions.session_hash = ? AND sessions.expires_at > ?
  `, [sessionHash, nowSeconds]);
  if (!row) return null;
  let profile;
  try {
    profile = JSON.parse(row.profileJson);
  } catch {
    return null;
  }
  const csrfToken = crypto.createHmac("sha256", deriveKey(secret, "csrf"))
    .update(sessionId).digest("base64url");
  return {
    sessionId,
    csrfToken,
    user: {
      userId: row.userId,
      role: row.role || "ATHLETE",
      identity: { issuer: row.issuer, subject: row.subject },
      authMethod: "oidc_browser",
      ...profile,
    },
  };
}

function verifyCsrfToken(session, supplied) {
  if (!session || typeof supplied !== "string") return false;
  const expected = Buffer.from(session.csrfToken);
  const actual = Buffer.from(supplied);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function destroyBrowserSession(db, req, res, { secret = getSessionSecret() } = {}) {
  const sessionId = readCookie(req, SESSION_COOKIE);
  if (sessionId && secret) {
    const sessionHash = crypto.createHash("sha256").update(sessionId).digest("hex");
    await ensureSessionSchema(db);
    await run(db, "DELETE FROM browser_sessions WHERE session_hash = ?", [sessionHash]);
  }
  res.append("Set-Cookie", `${SESSION_COOKIE}=; ${cookieOptions(req, 0)}`);
}

function setOidcFlowCookie(req, res, flow, secret = getSessionSecret()) {
  if (!secret) throw new Error("METRICCORE_SESSION_SECRET must be configured with at least 32 bytes");
  res.set("Set-Cookie", `${OIDC_FLOW_COOKIE}=${encryptCookie(flow, secret)}; ${cookieOptions(req, 600)}`);
}

function consumeOidcFlowCookie(req, res, secret = getSessionSecret()) {
  const encrypted = readCookie(req, OIDC_FLOW_COOKIE);
  res.append("Set-Cookie", `${OIDC_FLOW_COOKIE}=; ${cookieOptions(req, 0)}`);
  return secret && encrypted ? decryptCookie(encrypted, secret) : null;
}

module.exports = {
  OIDC_FLOW_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  createBrowserSession,
  consumeOidcFlowCookie,
  destroyBrowserSession,
  ensureSessionSchema,
  getBrowserSession,
  getSessionSecret,
  readCookie,
  setOidcFlowCookie,
  verifyCsrfToken,
};

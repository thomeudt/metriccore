const crypto = require("node:crypto");
const { resolveOrCreateIdentity } = require("./identityStore");

const CLOCK_SKEW_SECONDS = 5;
const MAX_TOKEN_LIFETIME_SECONDS = 60 * 60;
const DISCOVERY_CACHE_MS = 5 * 60 * 1000;
const SCOPES = Object.freeze({
  read: "metriccore:read",
  write: "metriccore:write",
  healthRead: "health:read",
  healthWrite: "health:write",
  intervalsRead: "intervals:read",
  intervalsWrite: "intervals:write",
});

let discoveryCache;
let jwksCache;

function getOidcResourceConfig(env = process.env) {
  const issuer = env.METRICCORE_OIDC_ISSUER;
  const audience = env.METRICCORE_OIDC_AUDIENCE;
  const jwksUri = env.METRICCORE_OIDC_JWKS_URI;
  const clientId = env.METRICCORE_OIDC_CLIENT_ID || null;
  const allowedGroups = new Set(
    (env.OIDC_ALLOWED_GROUPS || "").split(",").map((group) => group.trim()).filter(Boolean),
  );
  const adminGroups = new Set(
    (env.OIDC_ADMIN_GROUPS || "").split(",").map((group) => group.trim()).filter(Boolean),
  );
  if (!issuer || !audience || !jwksUri || allowedGroups.size === 0) return null;
  try {
    const url = new URL(issuer);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      return null;
    }
    if (url.username || url.password || url.search || url.hash) return null;
    validateRequestUrl(jwksUri, url.origin);
    const resourceUrl = new URL(audience);
    if (resourceUrl.protocol !== "https:" &&
        resourceUrl.hostname !== "localhost" && resourceUrl.hostname !== "127.0.0.1") {
      return null;
    }
    if (resourceUrl.username || resourceUrl.password || resourceUrl.search || resourceUrl.hash) return null;
  } catch {
    return null;
  }
  return { issuer, audience, jwksUri: new URL(jwksUri).href, clientId, allowedGroups, adminGroups };
}

function getProtectedResourceMetadata(env = process.env) {
  const config = getOidcResourceConfig(env);
  if (!config) return null;
  return {
    resource: config.audience,
    authorization_servers: [config.issuer],
    scopes_supported: Object.values(SCOPES),
    bearer_methods_supported: ["header"],
  };
}

function getProtectedResourceMetadataUrl(config = getOidcResourceConfig()) {
  if (!config) return null;
  const resourceUrl = new URL(config.audience);
  const resourcePath = resourceUrl.pathname.replace(/\/$/, "");
  return `${resourceUrl.origin}/.well-known/oauth-protected-resource${resourcePath}`;
}

function decodeSegment(segment) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    return Buffer.from(segment, "base64url");
  } catch {
    return null;
  }
}

function parseJsonSegment(segment) {
  const decoded = decodeSegment(segment);
  if (!decoded) return null;
  try {
    const value = JSON.parse(decoded.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function validateRequestUrl(url, expectedOrigin) {
  const requestUrl = new URL(url);
  if (requestUrl.origin !== expectedOrigin ||
      (requestUrl.protocol !== "https:" &&
        !(requestUrl.protocol === "http:" &&
          (requestUrl.hostname === "localhost" || requestUrl.hostname === "127.0.0.1"))) ||
      requestUrl.username || requestUrl.password || requestUrl.hash) {
    throw new Error("OIDC request URL is outside the configured issuer origin");
  }
  return requestUrl;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`OIDC metadata request failed (${response.status})`);
  return response.json();
}

async function getDiscovery(config, now = Date.now()) {
  if (discoveryCache?.issuer === config.issuer &&
      discoveryCache.jwksUri === config.jwksUri && discoveryCache.expiresAt > now) {
    return discoveryCache.value;
  }
  const issuerUrl = new URL(config.issuer);
  const discoveryUrl = `${issuerUrl.href.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const metadata = await fetchJson(discoveryUrl);
  if (metadata.issuer !== config.issuer || typeof metadata.jwks_uri !== "string") {
    throw new Error("OIDC discovery issuer or JWKS URI is invalid");
  }
  const discoveredJwksUri = validateRequestUrl(metadata.jwks_uri, issuerUrl.origin).href;
  if (discoveredJwksUri !== config.jwksUri) {
    throw new Error("OIDC discovery JWKS URI does not match the configured JWKS URI");
  }
  discoveryCache = {
    issuer: config.issuer, jwksUri: config.jwksUri, value: metadata, expiresAt: now + DISCOVERY_CACHE_MS,
  };
  jwksCache = null;
  return metadata;
}

async function getSigningKey(config, keyId, algorithm, now = Date.now()) {
  await getDiscovery(config, now);
  if (!jwksCache || jwksCache.uri !== config.jwksUri || jwksCache.expiresAt <= now) {
    const jwks = await fetchJson(config.jwksUri);
    if (!Array.isArray(jwks.keys)) throw new Error("OIDC JWKS response is invalid");
    jwksCache = { uri: config.jwksUri, keys: jwks.keys, expiresAt: now + DISCOVERY_CACHE_MS };
  }
  const matches = jwksCache.keys.filter((key) =>
    key.kid === keyId &&
    key.use !== "enc" &&
    (!key.key_ops || key.key_ops.includes("verify")) &&
    (!key.alg || key.alg === algorithm) &&
    ((algorithm === "RS256" && key.kty === "RSA") ||
      (algorithm === "ES256" && key.kty === "EC" && key.crv === "P-256")),
  );
  if (matches.length !== 1) return null;
  const publicKey = crypto.createPublicKey({ key: matches[0], format: "jwk" });
  if (algorithm === "RS256" &&
      (publicKey.asymmetricKeyType !== "rsa" ||
        (publicKey.asymmetricKeyDetails?.modulusLength || 0) < 2048)) return null;
  if (algorithm === "ES256" &&
      (publicKey.asymmetricKeyType !== "ec" ||
        publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1")) return null;
  return publicKey;
}

function hasAllowedGroup(claims, allowedGroups) {
  return Array.isArray(claims.groups) &&
    claims.groups.some((group) => typeof group === "string" && allowedGroups.has(group));
}

function getUserRole(claims, config) {
  const isAdmin = Array.isArray(claims.groups) &&
    claims.groups.some((group) => typeof group === "string" && config.adminGroups?.has(group));
  return isAdmin ? "ADMIN" : "ATHLETE";
}

async function verifyOidcIdToken(token, config, nonce, {
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  if (typeof token !== "string" || token.length > 16_384 || !nonce) return null;
  const segments = token.split(".");
  if (segments.length !== 3 || segments.some((segment) => !segment)) return null;
  const [encodedHeader, encodedClaims, encodedSignature] = segments;
  const header = parseJsonSegment(encodedHeader);
  const claims = parseJsonSegment(encodedClaims);
  const signature = decodeSegment(encodedSignature);
  if (!header || !claims || !signature ||
      !["RS256", "ES256"].includes(header.alg) ||
      typeof header.kid !== "string" ||
      header.crit !== undefined ||
      header.b64 === false ||
      (header.typ !== undefined && header.typ !== "JWT")) return null;
  try {
    const key = await getSigningKey(config, header.kid, header.alg);
    if (!key) return null;
    const verifyOptions = header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key;
    const algorithm = header.alg === "RS256" ? "RSA-SHA256" : "sha256";
    if (!crypto.verify(algorithm, Buffer.from(`${encodedHeader}.${encodedClaims}`),
      verifyOptions, signature)) return null;
  } catch {
    return null;
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const nonceBytes = typeof claims.nonce === "string" ? Buffer.from(claims.nonce) : Buffer.alloc(0);
  const expectedNonceBytes = Buffer.from(nonce);
  if (claims.iss !== config.issuer || !audiences.includes(config.clientId) ||
      (claims.azp !== undefined && claims.azp !== config.clientId) ||
      (audiences.length > 1 && claims.azp !== config.clientId)) return null;
  if (typeof claims.sub !== "string" || !claims.sub ||
      typeof claims.nonce !== "string" ||
      nonceBytes.length !== expectedNonceBytes.length ||
      !crypto.timingSafeEqual(nonceBytes, expectedNonceBytes) ||
      !Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat) ||
      claims.iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      claims.iat < nowSeconds - MAX_TOKEN_LIFETIME_SECONDS ||
      claims.exp <= nowSeconds || claims.exp <= claims.iat ||
      claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SECONDS ||
      (claims.nbf !== undefined &&
        (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS)) ||
      !hasAllowedGroup(claims, config.allowedGroups)) return null;
  return claims;
}

function hasScope(claims, required) {
  if (typeof claims.scope !== "string") return false;
  const scopes = new Set(claims.scope.split(/\s+/).filter(Boolean));
  return scopes.has(required);
}

function rejectAccessToken(reason) {
  if (process.env.METRICCORE_OIDC_DIAGNOSTICS === "true") {
    console.warn(`[AUTH] OIDC access token rejected: ${reason}`);
  }
  return null;
}

function getRequiredScope(method, requestPath = "/") {
  const pathname = String(requestPath).split("?", 1)[0].toLowerCase().replace(/\/+$/, "") || "/";
  if (pathname === "/api/v1/health/status" ||
      pathname === "/api/v1/health/observations" ||
      pathname === "/api/v1/health/daily-summary") {
    return ["GET", "HEAD"].includes(method) ? SCOPES.healthRead : SCOPES.healthWrite;
  }
  if (pathname === "/api/v1/health/consent" ||
      pathname === "/api/v1/health/observations/batch" ||
      /^\/api\/v1\/health\/providers\/[^/]+$/.test(pathname)) {
    return SCOPES.healthWrite;
  }
  const intervalsPath = pathname === "/api/integrations/intervals" ||
    pathname.startsWith("/api/integrations/intervals/");
  if (intervalsPath) {
    if (pathname === "/api/integrations/intervals/test" && method === "POST") {
      return SCOPES.intervalsRead;
    }
    return ["GET", "HEAD"].includes(method) ? SCOPES.intervalsRead : SCOPES.intervalsWrite;
  }
  return ["GET", "HEAD"].includes(method) ? SCOPES.read : SCOPES.write;
}

async function validateOidcAccessToken(token, {
  config = getOidcResourceConfig(),
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  if (!config) return rejectAccessToken("resource_configuration");
  if (typeof token !== "string" || token.length > 16_384) return rejectAccessToken("token_format");
  const segments = token.split(".");
  if (segments.length !== 3 || segments.some((segment) => !segment)) return rejectAccessToken("token_format");
  const [encodedHeader, encodedClaims, encodedSignature] = segments;
  const header = parseJsonSegment(encodedHeader);
  const claims = parseJsonSegment(encodedClaims);
  const signature = decodeSegment(encodedSignature);
  if (!header || !claims || !signature ||
      !["RS256", "ES256"].includes(header.alg) ||
      typeof header.kid !== "string" ||
      header.crit !== undefined ||
      header.b64 === false ||
      (header.typ !== undefined && !["JWT", "at+jwt"].includes(header.typ))) return rejectAccessToken("token_header");

  try {
    const key = await getSigningKey(config, header.kid, header.alg);
    if (!key) return rejectAccessToken("signing_key");
    const verifyOptions = header.alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key;
    const algorithm = header.alg === "RS256" ? "RSA-SHA256" : "sha256";
    if (!crypto.verify(algorithm, Buffer.from(`${encodedHeader}.${encodedClaims}`),
      verifyOptions, signature)) return rejectAccessToken("signature");
  } catch {
    return rejectAccessToken("discovery_or_signing_key");
  }

  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== config.issuer) return rejectAccessToken("issuer");
  if (!audiences.includes(config.audience)) return rejectAccessToken("audience");
  if (config.clientId && audiences.includes(config.clientId)) return rejectAccessToken("client_id");
  if (claims.nonce !== undefined) return rejectAccessToken("token_type");
  if (typeof claims.sub !== "string" || !claims.sub ||
      typeof claims.client_id !== "string" || !claims.client_id ||
      !Number.isSafeInteger(claims.exp) || !Number.isSafeInteger(claims.iat)) return rejectAccessToken("required_claims");
  if (claims.iat > nowSeconds + CLOCK_SKEW_SECONDS ||
      claims.iat < nowSeconds - MAX_TOKEN_LIFETIME_SECONDS ||
      claims.exp <= nowSeconds ||
      claims.exp <= claims.iat ||
      claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SECONDS ||
      (claims.nbf !== undefined &&
        (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS))) return rejectAccessToken("token_time");
  return claims;
}

async function verifyOidcAccessToken(token, db, method, requestPath, options = {}) {
  const config = options.config === undefined ? getOidcResourceConfig() : options.config;
  const claims = await validateOidcAccessToken(token, { ...options, config });
  if (!claims) return null;
  if (!hasScope(claims, getRequiredScope(method, requestPath))) return rejectAccessToken("scope");
  const path = String(requestPath).split("?", 1)[0].toLowerCase().replace(/\/+$/, "");
  if (method === "POST" &&
      /^\/api\/v2\/sessions\/plans\/[^/]+\/sessions\/[^/]+\/workout-sync(?:\/(?:reconcile|delete|release))?$/.test(path) &&
      !hasScope(claims, SCOPES.intervalsWrite)) return rejectAccessToken("scope");
  if (!hasAllowedGroup(claims, config.allowedGroups)) return rejectAccessToken("group");

  try {
    const identity = await resolveOrCreateIdentity(db, {
      issuer: claims.iss,
      subject: claims.sub,
      role: getUserRole(claims, config),
    });
    return {
      userId: identity.userId,
      role: identity.role,
      identity: { issuer: claims.iss, subject: claims.sub },
      authMethod: "oidc_access_token",
      scopes: typeof claims.scope === "string"
        ? claims.scope.split(/\s+/).filter(Boolean)
        : [],
    };
  } catch (error) {
    console.error("[AUTH] OIDC identity mapping failed:", error.message);
    return null;
  }
}

async function verifyConnectAccessToken(token, options = {}) {
  const config = options.config === undefined ? getOidcResourceConfig() : options.config;
  const claims = await validateOidcAccessToken(token, { ...options, config });
  if (!claims) return "invalid_token";

  const reject = (reason) => {
    if (process.env.METRICCORE_OIDC_DIAGNOSTICS === "true") {
      console.warn(`[AUTH] Connect access token rejected: ${reason}`);
    }
    return "invalid_token";
  };
  const nativeClientId = process.env.METRICCORE_CONNECT_CLIENT_ID?.trim();
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(config.audience) ||
      audiences.some((audience) => audience !== config.audience && audience !== config.issuer)) {
    return reject("audience");
  }
  if (!nativeClientId || nativeClientId === config.clientId ||
      claims.client_id !== nativeClientId || audiences.includes(nativeClientId)) return reject("client_id");
  if (claims.token_use === "id") return reject("token_type");
  if (!hasAllowedGroup(claims, config.allowedGroups)) return "account_not_allowed";
  if (!hasScope(claims, SCOPES.healthRead) || !hasScope(claims, SCOPES.healthWrite)) {
    return "insufficient_scope";
  }
  return null;
}

function resetOidcMetadataCacheForTests() {
  discoveryCache = undefined;
  jwksCache = undefined;
}

module.exports = {
  SCOPES,
  getOidcResourceConfig,
  getProtectedResourceMetadata,
  getProtectedResourceMetadataUrl,
  verifyOidcAccessToken,
  verifyConnectAccessToken,
  verifyOidcIdToken,
  getDiscovery,
  hasAllowedGroup,
  getUserRole,
  getRequiredScope,
  resetOidcMetadataCacheForTests,
};

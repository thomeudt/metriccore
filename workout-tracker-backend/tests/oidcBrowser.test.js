const crypto = require("node:crypto");
const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { createOidcRouter } = require("../services/oidcBrowser");
const createAuthRouter = require("../routes/authRoutes");
const { resetOidcMetadataCacheForTests } = require("../services/oidcAccessToken");

function signIdToken(privateKey, claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", typ: "JWT", kid: "browser-key" });
  const payload = encode(claims);
  const input = `${header}.${payload}`;
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

describe("OIDC browser authorization code flow", () => {
  let db;
  let app;
  let agent;
  let pair;
  const envKeys = [
    "METRICCORE_OIDC_ISSUER",
    "METRICCORE_OIDC_JWKS_URI",
    "METRICCORE_OIDC_AUDIENCE",
    "OIDC_ALLOWED_GROUPS",
    "OIDC_ADMIN_GROUPS",
    "METRICCORE_OIDC_CLIENT_ID",
    "METRICCORE_OIDC_CLIENT_SECRET",
    "METRICCORE_OIDC_REDIRECT_URI",
    "METRICCORE_WEB_ORIGIN",
    "METRICCORE_SESSION_SECRET",
    "GOOGLE_AUTH_ENABLED",
  ];
  const oldEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  beforeEach(() => {
    for (const key of envKeys) delete process.env[key];
    Object.assign(process.env, {
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
      METRICCORE_OIDC_CLIENT_ID: "metriccore-web",
      METRICCORE_OIDC_CLIENT_SECRET: "test-client-secret",
      METRICCORE_OIDC_REDIRECT_URI: "https://api.example/auth/oidc/callback",
      METRICCORE_WEB_ORIGIN: "https://app.example",
      METRICCORE_SESSION_SECRET: "test-only-session-secret-that-is-at-least-32-bytes-long",
    });
    resetOidcMetadataCacheForTests();
    pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    db = new sqlite3.Database(":memory:");
    app = express();
    app.use(createOidcRouter(db));
    app.use(createAuthRouter(db));
    agent = request.agent(app);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    resetOidcMetadataCacheForTests();
    await promisify(db.close.bind(db))();
    for (const key of envKeys) {
      if (oldEnv[key] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[key];
    }
  });

  test("limits auth requests without counting unrelated API traffic", async () => {
    app.get("/api/probe", (_req, res) => res.sendStatus(204));
    for (let i = 0; i < 35; i++) await agent.get("/api/probe").expect(204);
    for (let i = 0; i < 30; i++) await agent.get("/auth/config").expect(200);
    await agent.get("/auth/config").expect(429);
  });

  test("rate limits account linking independently of unrelated API traffic", async () => {
    app.get("/api/probe", (_req, res) => res.sendStatus(204));
    for (let i = 0; i < 35; i++) await agent.get("/api/probe").expect(204);
    for (let i = 0; i < 30; i++) await agent.post("/api/auth/link/google").expect(401);
    await agent.post("/api/auth/link/google").expect(429);
  });

  test("uses PKCE, state and nonce; validates ID token before creating an HTTP-only session", async () => {
    process.env.OIDC_ADMIN_GROUPS = "metriccore-admins";
    const jwk = pair.publicKey.export({ format: "jwk" });
    const claims = {
      iss: process.env.METRICCORE_OIDC_ISSUER,
      aud: process.env.METRICCORE_OIDC_CLIENT_ID,
      sub: "oidc-browser-subject",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      groups: ["metriccore-users", "metriccore-admins"],
    };
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (url, options = {}) => {
      if (String(url).endsWith("/.well-known/openid-configuration")) {
        return {
          ok: true,
          json: async () => ({
            issuer: claims.iss,
            authorization_endpoint: `${claims.iss}/authorize`,
            token_endpoint: `${claims.iss}/token`,
            jwks_uri: `${claims.iss}/jwks`,
            token_endpoint_auth_methods_supported: ["client_secret_basic"],
          }),
        };
      }
      if (String(url).endsWith("/jwks")) {
        return { ok: true, json: async () => ({ keys: [{ ...jwk, kid: "browser-key", use: "sig", alg: "RS256" }] }) };
      }
      if (String(url).endsWith("/token")) {
        const form = new URLSearchParams(options.body);
        expect(form.get("grant_type")).toBe("authorization_code");
        expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{64}$/);
        expect(form.has("client_secret")).toBe(false);
        expect(options.headers.Authorization).toBe(`Basic ${Buffer.from(
          "metriccore-web:test-client-secret",
        ).toString("base64")}`);
        const nonce = authorizationUrl.searchParams.get("nonce");
        return { ok: true, json: async () => ({ id_token: signIdToken(pair.privateKey, { ...claims, nonce }) }) };
      }
      throw new Error(`Unexpected OIDC URL ${url}`);
    });

    const start = await agent.get("/auth/oidc/login").expect(302);
    const authorizationUrl = new URL(start.headers.location);
    expect(authorizationUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorizationUrl.searchParams.get("state")).toHaveLength(43);
    expect(authorizationUrl.searchParams.get("nonce")).toHaveLength(43);
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(process.env.METRICCORE_OIDC_REDIRECT_URI);
    expect(start.headers["set-cookie"][0]).toContain("HttpOnly");

    const callback = await agent.get("/auth/oidc/callback")
      .query({ code: "authorization-code", state: authorizationUrl.searchParams.get("state") })
      .expect(303);
    expect(callback.headers.location).toBe("https://app.example");
    expect(callback.headers["set-cookie"].some((value) => value.startsWith("metriccore_session="))).toBe(true);

    const session = await agent.get("/auth/session").expect(200);
    expect(session.body.user).toMatchObject({
      userId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      authMethod: "oidc_browser",
      role: "ADMIN",
      identity: { issuer: claims.iss, subject: claims.sub },
    });
    expect(session.body.csrfToken).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test("rejects state mismatch before contacting the token endpoint", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        issuer: process.env.METRICCORE_OIDC_ISSUER,
        authorization_endpoint: "https://issuer.example/authorize",
        token_endpoint: "https://issuer.example/token",
        jwks_uri: "https://issuer.example/jwks",
      }),
    });
    const start = await agent.get("/auth/oidc/login").expect(302);
    const state = new URL(start.headers.location).searchParams.get("state");
    await agent.get("/auth/oidc/callback").query({ code: "code", state: `${state}bad` }).expect(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("does not provision first-login users outside the server-side group allowlist", async () => {
    const jwk = pair.publicKey.export({ format: "jwk" });
    const claims = {
      iss: process.env.METRICCORE_OIDC_ISSUER,
      aud: process.env.METRICCORE_OIDC_CLIENT_ID,
      sub: "ineligible-subject",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      groups: ["not-invited"],
    };
    jest.spyOn(global, "fetch").mockImplementation(async (url) => {
      if (String(url).endsWith("/.well-known/openid-configuration")) {
        return {
          ok: true,
          json: async () => ({
            issuer: claims.iss,
            authorization_endpoint: `${claims.iss}/authorize`,
            token_endpoint: `${claims.iss}/token`,
            jwks_uri: `${claims.iss}/jwks`,
          }),
        };
      }
      if (String(url).endsWith("/jwks")) {
        return { ok: true, json: async () => ({ keys: [{ ...jwk, kid: "browser-key", use: "sig", alg: "RS256" }] }) };
      }
      if (String(url).endsWith("/token")) {
        return { ok: true, json: async () => ({ id_token: signIdToken(
          pair.privateKey,
          { ...claims, nonce: authorizationUrl.searchParams.get("nonce") },
        ) }) };
      }
      throw new Error(`Unexpected OIDC URL ${url}`);
    });

    const start = await agent.get("/auth/oidc/login").expect(302);
    const authorizationUrl = new URL(start.headers.location);
    await agent.get("/auth/oidc/callback")
      .query({ code: "authorization-code", state: authorizationUrl.searchParams.get("state") })
      .expect(401);
    const usersTable = await new Promise((resolve, reject) => db.get(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'",
      (error, row) => error ? reject(error) : resolve(row),
    ));
    expect(usersTable).toBeUndefined();
  });
});

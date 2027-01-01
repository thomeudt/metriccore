const crypto = require("node:crypto");
const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const createConnectRouter = require("../routes/connectRoutes");
const { ensureIdentitySchema } = require("../services/identityStore");
const { resetOidcMetadataCacheForTests, verifyOidcAccessToken } = require("../services/oidcAccessToken");

function sign(pair, claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", typ: "at+jwt", kid: "test-key" })}.${encode(claims)}`;
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url")}`;
}

describe("MetricCore Connect", () => {
  const env = [
    "METRICCORE_OIDC_ISSUER", "METRICCORE_OIDC_AUDIENCE", "METRICCORE_OIDC_JWKS_URI",
    "OIDC_ALLOWED_GROUPS", "OIDC_ADMIN_GROUPS", "METRICCORE_OIDC_CLIENT_ID",
    "METRICCORE_OIDC_CLIENT_SECRET", "METRICCORE_CONNECT_CLIENT_ID", "METRICCORE_CONNECT_SERVER_NAME",
    "METRICCORE_OIDC_DIAGNOSTICS",
  ];
  const original = Object.fromEntries(env.map((key) => [key, process.env[key]]));
  let app;
  let db;
  let pair;
  let claims;

  beforeEach(async () => {
    for (const key of env) delete process.env[key];
    Object.assign(process.env, {
      METRICCORE_OIDC_ISSUER: "https://id.example",
      METRICCORE_OIDC_AUDIENCE: "https://metriccore.example/api",
      METRICCORE_OIDC_JWKS_URI: "https://id.example/jwks",
      OIDC_ALLOWED_GROUPS: "allowed-group",
      OIDC_ADMIN_GROUPS: "admin-group",
      METRICCORE_OIDC_CLIENT_ID: "browser-client",
      METRICCORE_OIDC_CLIENT_SECRET: "test-secret",
      METRICCORE_CONNECT_CLIENT_ID: "native-public-client-id",
    });
    resetOidcMetadataCacheForTests();
    pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = pair.publicKey.export({ format: "jwk" });
    jest.spyOn(global, "fetch").mockImplementation(async (url) => ({
      ok: true,
      json: async () => String(url).endsWith("openid-configuration")
        ? { issuer: "https://id.example", jwks_uri: "https://id.example/jwks" }
        : { keys: [{ ...jwk, kid: "test-key", alg: "RS256", use: "sig" }] },
    }));
    const now = Math.floor(Date.now() / 1000);
    claims = {
      iss: "https://id.example", aud: "https://metriccore.example/api",
      sub: "synthetic-user", client_id: "native-public-client-id",
      iat: now - 1, exp: now + 300, groups: ["allowed-group"],
      scope: "openid health:read health:write",
    };
    db = new sqlite3.Database(":memory:");
    await ensureIdentitySchema(db);
    app = express();
    app.use(createConnectRouter());
    app.get("/api/existing", async (req, res) => {
      const user = await verifyOidcAccessToken((req.get("Authorization") || "").slice(7), db, "GET", "/api/existing");
      res.sendStatus(user ? 200 : 401);
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    resetOidcMetadataCacheForTests();
    await promisify(db.close.bind(db))();
    for (const key of env) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });

  test("publishes only public configuration derived from the configured resource, not Host", async () => {
    const response = await request(app).get("/.well-known/metriccore-connect")
      .set("Host", "attacker.example").expect(200);
    expect(response.headers["cache-control"]).toBe("public, max-age=300");
    expect(response.body).toEqual({
      schema_version: "1.0", service: "metriccore", name: "MetricCore",
      server_url: "https://metriccore.example", issuer: "https://id.example",
      client_id: "native-public-client-id", resource: "https://metriccore.example/api",
      scopes: ["openid", "profile", "groups", "offline_access", "health:read", "health:write"],
    });
    expect(JSON.stringify(response.body)).not.toMatch(/test-secret|allowed-group|admin-group|jwks/);
    process.env.METRICCORE_CONNECT_SERVER_NAME = "Test server";
    expect((await request(app).get("/.well-known/metriccore-connect")).body.name).toBe("Test server");
  });

  test.each(["missing client", "missing OIDC", "same client", "missing JWKS"])(
    "returns an uncached JSON configuration error for %s", async (scenario) => {
      if (scenario === "missing client") delete process.env.METRICCORE_CONNECT_CLIENT_ID;
      if (scenario === "missing OIDC") delete process.env.METRICCORE_OIDC_ISSUER;
      if (scenario === "missing JWKS") delete process.env.METRICCORE_OIDC_JWKS_URI;
      if (scenario === "same client") process.env.METRICCORE_CONNECT_CLIENT_ID = "browser-client";
      const response = await request(app).get("/.well-known/metriccore-connect").expect(503);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toEqual({
        service: "metriccore", error: expect.any(String), code: "connect_not_configured",
      });
    },
  );

  test("accepts a valid token without altering consent or creating an identity", async () => {
    process.env.METRICCORE_CONNECT_SERVER_NAME = "Test server";
    const response = await request(app).get("/api/v1/connect/status")
      .set("Authorization", `Bearer ${sign(pair, claims)}`).expect(200);
    expect(response.body).toEqual({ schema_version: "1.0", connected: true, server_name: "Test server" });
    expect(response.headers["cache-control"]).toBe("no-store");
    const row = await promisify(db.get.bind(db))("SELECT count(*) AS count FROM users");
    expect(row.count).toBe(0);
  });

  test.each([
    ["resource audience string", "https://metriccore.example/api"],
    ["resource-only audience array", ["https://metriccore.example/api"]],
    ["resource followed by issuer", ["https://metriccore.example/api", "https://id.example"]],
    ["issuer followed by resource", ["https://id.example", "https://metriccore.example/api"]],
  ])("accepts %s", async (_name, aud) => {
    const response = await request(app).get("/api/v1/connect/status")
      .set("Authorization", `Bearer ${sign(pair, { ...claims, aud })}`).expect(200);
    expect(response.body.connected).toBe(true);
  });

  test.each([
    ["wrong group", { groups: ["other"] }, "account_not_allowed"],
    ["group before scope", { groups: ["other"], scope: "" }, "account_not_allowed"],
    ["missing read", { scope: "health:write" }, "insufficient_scope"],
    ["missing write", { scope: "health:read" }, "insufficient_scope"],
  ])("returns %s only after verification and never creates a user", async (_name, patch, code) => {
    const response = await request(app).get("/api/v1/connect/status")
      .set("Authorization", `Bearer ${sign(pair, { ...claims, ...patch })}`).expect(403);
    expect(response.body.code).toBe(code);
    expect(response.headers["cache-control"]).toBe("no-store");
    const row = await promisify(db.get.bind(db))("SELECT count(*) AS count FROM users");
    expect(row.count).toBe(0);
  });

  test.each([
    ["wrong audience", { aud: "https://other.example/api", groups: ["other"] }],
    ["issuer without resource audience", { aud: ["https://id.example"] }],
    ["resource and foreign audience", {
      aud: ["https://metriccore.example/api", "https://other.example/api"],
    }],
    ["resource, issuer, and foreign audience", {
      aud: ["https://metriccore.example/api", "https://id.example", "https://other.example/api"],
    }],
    ["browser client", { client_id: "browser-client" }],
    ["other client", { client_id: "mcp-client" }],
    ["other client with disallowed group", { client_id: "mcp-client", groups: ["other"] }],
    ["expired", { exp: 1, groups: ["other"] }],
    ["ID token", { aud: "browser-client", nonce: "test-nonce" }],
    ["ID token with resource audience", { nonce: "test-nonce" }],
    ["ID token with both audiences", { aud: ["https://metriccore.example/api", "native-public-client-id"] }],
    ["ID token by token_use", { token_use: "id" }],
    ["wrong issuer", { iss: "https://other.example", groups: ["other"] }],
    ["overlong lifetime", { exp: 4_000_000_000 }],
  ])("rejects %s as invalid rather than exposing authorization reasons", async (_name, patch) => {
    const response = await request(app).get("/api/v1/connect/status")
      .set("Authorization", `Bearer ${sign(pair, { ...claims, ...patch })}`).expect(401);
    expect(response.body.code).toBe("invalid_token");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["www-authenticate"]).toBe(
      'Bearer resource_metadata="https://metriccore.example/.well-known/oauth-protected-resource/api"',
    );
  });

  test.each([
    ["audience", { aud: ["https://metriccore.example/api", "https://other.example/api"] }],
    ["client_id", { client_id: "other-client" }],
    ["token_type", { token_use: "id" }],
  ])("logs only the fixed %s rejection reason when diagnostics are enabled", async (reason, patch) => {
    process.env.METRICCORE_OIDC_DIAGNOSTICS = "true";
    const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
    await request(app).get("/api/v1/connect/status")
      .set("Authorization", `Bearer ${sign(pair, { ...claims, ...patch })}`).expect(401);
    expect(warning).toHaveBeenCalledWith(`[AUTH] Connect access token rejected: ${reason}`);
    expect(warning.mock.calls).toHaveLength(1);
  });

  test.each(["missing", "empty", "same as browser"])(
    "rejects a valid token when the native client configuration is %s", async (scenario) => {
      if (scenario === "missing") delete process.env.METRICCORE_CONNECT_CLIENT_ID;
      if (scenario === "empty") process.env.METRICCORE_CONNECT_CLIENT_ID = " ";
      if (scenario === "same as browser") {
        process.env.METRICCORE_CONNECT_CLIENT_ID = "browser-client";
        claims.client_id = "browser-client";
      }
      const response = await request(app).get("/api/v1/connect/status")
        .set("Authorization", `Bearer ${sign(pair, claims)}`).expect(401);
      expect(response.body.code).toBe("invalid_token");
      expect(response.headers["cache-control"]).toBe("no-store");
    },
  );

  test("rejects incorrect signatures, Google tokens, browser sessions and missing authorization", async () => {
    const otherPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    for (const token of [sign(otherPair, { ...claims, groups: ["other"] }), "google-id-token", ""]) {
      const response = await request(app).get("/api/v1/connect/status")
        .set("Cookie", "metriccore_session=synthetic")
        .set("Authorization", token ? `Bearer ${token}` : "").expect(401);
      expect(response.body.code).toBe("invalid_token");
    }
  });

  test("existing API verification still rejects wrong groups and missing general scope", async () => {
    for (const patch of [
      { groups: ["other"], scope: "metriccore:read" },
      { scope: "health:read health:write" },
    ]) {
      await request(app).get("/api/existing")
        .set("Authorization", `Bearer ${sign(pair, { ...claims, ...patch })}`).expect(401);
    }
  });

  test("rate limits Connect requests without caching errors", async () => {
    for (let i = 0; i < 30; i++) await request(app).get("/.well-known/metriccore-connect").expect(200);
    const response = await request(app).get("/.well-known/metriccore-connect").expect(429);
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});

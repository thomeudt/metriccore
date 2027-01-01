const crypto = require("node:crypto");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const {
  ensureIdentitySchema,
  findUserByIdentity,
  linkExternalIdentity,
  resolveOrCreateIdentity,
} = require("../services/identityStore");
const {
  getOidcResourceConfig,
  getProtectedResourceMetadata,
  getProtectedResourceMetadataUrl,
  getDiscovery,
  getRequiredScope,
  getUserRole,
  resetOidcMetadataCacheForTests,
  verifyOidcAccessToken,
} = require("../services/oidcAccessToken");

function signToken(privateKey, claims, header = { alg: "RS256", typ: "at+jwt", kid: "key-1" }) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = `${encode(header)}.${encode(claims)}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

describe("identity migration foundations", () => {
  let db;

  beforeEach(async () => {
    resetOidcMetadataCacheForTests();
    db = new sqlite3.Database(":memory:");
    await ensureIdentitySchema(db);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    resetOidcMetadataCacheForTests();
    await promisify(db.close.bind(db))();
  });

  test("maps exact issuer and subject while preserving legacy Google user IDs", async () => {
    const first = await resolveOrCreateIdentity(db, {
      issuer: "https://accounts.google.com",
      subject: "google-subject",
      legacyUserId: "google_google-subject",
    });
    const same = await resolveOrCreateIdentity(db, {
      issuer: "https://accounts.google.com",
      subject: "google-subject",
      legacyUserId: "different-legacy-value",
    });
    const otherIssuer = await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "google-subject",
    });

    expect(first.userId).toBe("google_google-subject");
    expect(same.userId).toBe(first.userId);
    expect(otherIssuer.userId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(otherIssuer.userId).not.toBe(first.userId);
    expect(otherIssuer.role).toBe("ATHLETE");
    expect(await findUserByIdentity(db, "https://accounts.google.com", "google-subject"))
      .toEqual({ userId: first.userId });
  });

  test("does not find or link identities by email", async () => {
    const user = await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "oidc-subject",
    });
    expect(user.userId).toBeTruthy();
    expect(await findUserByIdentity(db, "https://issuer.example", "different-subject")).toBeUndefined();
  });

  test("provides resource-path-aware RFC 9728 metadata discovery", () => {
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    });

    expect(getProtectedResourceMetadataUrl(config))
      .toBe("https://api.example/.well-known/oauth-protected-resource/metriccore");
    expect(getProtectedResourceMetadataUrl(getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "http://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    }))).toBeNull();
  });

  test.each([
    "https://internal.example/jwks",
    "http://issuer.example/jwks",
    "https://issuer.example.evil.example/jwks",
    "https://user@issuer.example/jwks",
    "https://issuer.example/jwks#fragment",
  ])("rejects unsafe JWKS URI %s before making a second request", async (jwksUri) => {
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        issuer: config.issuer,
        jwks_uri: jwksUri,
      }),
    });

    await expect(getDiscovery(config)).rejects.toThrow("configured issuer origin");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("rejects a same-origin JWKS URI not explicitly configured", async () => {
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ issuer: config.issuer, jwks_uri: "https://issuer.example/admin" }),
    });
    await expect(getDiscovery(config)).rejects.toThrow("does not match the configured JWKS URI");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("revalidates cached discovery when the configured JWKS URI changes", async () => {
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    });
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ issuer: config.issuer, jwks_uri: config.jwksUri }),
    });
    await expect(getDiscovery(config)).resolves.toMatchObject({ jwks_uri: config.jwksUri });
    await expect(getDiscovery({ ...config, jwksUri: "https://issuer.example/other" }))
      .rejects.toThrow("does not match the configured JWKS URI");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("assigns ADMIN only from an exact configured group", () => {
    const config = {
      adminGroups: new Set(["metriccore-admins"]),
    };
    expect(getUserRole({ groups: ["metriccore-admins"] }, config)).toBe("ADMIN");
    expect(getUserRole({ groups: ["prefix-metriccore-admins"] }, config)).toBe("ATHLETE");
    expect(getUserRole({ groups: "metriccore-admins" }, config)).toBe("ATHLETE");
  });

  test("adds the default ATHLETE role to the earlier additive user schema", async () => {
    const legacyDb = new sqlite3.Database(":memory:");
    try {
      await new Promise((resolve, reject) => legacyDb.exec(`
        CREATE TABLE users (user_id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
        INSERT INTO users (user_id) VALUES ('existing-user');
      `, (error) => error ? reject(error) : resolve()));
      await ensureIdentitySchema(legacyDb);
      const row = await new Promise((resolve, reject) => legacyDb.get(
        "SELECT role FROM users WHERE user_id = 'existing-user'",
        (error, result) => error ? reject(error) : resolve(result),
      ));
      expect(row.role).toBe("ATHLETE");
    } finally {
      await promisify(legacyDb.close.bind(legacyDb))();
    }
  });

  test("serializes first-time identity creation on a shared SQLite connection", async () => {
    const identities = await Promise.all(Array.from({ length: 8 }, () =>
      resolveOrCreateIdentity(db, {
        issuer: "https://issuer.example",
        subject: "same-subject",
      }),
    ));
    expect(new Set(identities.map(({ userId }) => userId)).size).toBe(1);
  });

  test("explicitly links an unclaimed Google identity only when it has no legacy data", async () => {
    const oidcUser = await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "oidc-subject",
    });
    await expect(linkExternalIdentity(db, {
      userId: oidcUser.userId,
      issuer: "https://accounts.google.com",
      subject: "google-subject",
      oidcIssuer: "https://issuer.example",
      oidcSubject: "oidc-subject",
    })).resolves.toMatchObject({ userId: oidcUser.userId, linked: true });
    expect(await resolveOrCreateIdentity(db, {
      issuer: "https://accounts.google.com",
      subject: "google-subject",
      legacyUserId: "google_google-subject",
    })).toEqual(oidcUser);
  });

  test("preserves the legacy Google user ID when linking identities with no OIDC data", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_legacy-subject', '2025-01-01');
    `, (error) => error ? reject(error) : resolve()));
    const oidcUser = await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "oidc-subject",
    });
    const linked = await linkExternalIdentity(db, {
      userId: oidcUser.userId,
      issuer: "https://accounts.google.com",
      subject: "legacy-subject",
      oidcIssuer: "https://issuer.example",
      oidcSubject: "oidc-subject",
    });
    expect(linked.userId).toBe("google_legacy-subject");
    expect(await findUserByIdentity(db, "https://accounts.google.com", "legacy-subject"))
      .toEqual({ userId: "google_legacy-subject" });
    expect(await findUserByIdentity(db, "https://issuer.example", "oidc-subject"))
      .toEqual({ userId: "google_legacy-subject" });
    const foreignKeyViolations = await new Promise((resolve, reject) => db.all(
      "PRAGMA foreign_key_check",
      (error, rows) => error ? reject(error) : resolve(rows),
    ));
    expect(foreignKeyViolations).toEqual([]);
    const oldData = await new Promise((resolve, reject) => db.get(
      "SELECT user_id FROM actuals WHERE date = '2025-01-01'",
      (error, row) => error ? reject(error) : resolve(row),
    ));
    expect(oldData.user_id).toBe("google_legacy-subject");
  });

  test("does not reassign an OIDC identity when its account already has data", async () => {
    const oidcUser = await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "oidc-subject",
    });
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_legacy-subject', '2025-01-01');
      INSERT INTO actuals VALUES ('${oidcUser.userId}', '2025-02-01');
    `, (error) => error ? reject(error) : resolve()));
    await expect(linkExternalIdentity(db, {
      userId: oidcUser.userId,
      issuer: "https://accounts.google.com",
      subject: "legacy-subject",
      oidcIssuer: "https://issuer.example",
      oidcSubject: "oidc-subject",
    })).rejects.toMatchObject({ code: "LINK_DATA_MIGRATION_REQUIRED" });
    expect(await findUserByIdentity(db, "https://issuer.example", "oidc-subject"))
      .toMatchObject({ userId: oidcUser.userId });
    expect(await findUserByIdentity(db, "https://accounts.google.com", "legacy-subject")).toBeUndefined();
  });

  test("validates an audience-bound user access token and resolves its exact OIDC identity", async () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = pair.publicKey.export({ format: "jwk" });
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/keys%2Fgroup/jwks?key=a%2Fb&key=x+y",
      OIDC_ALLOWED_GROUPS: "metriccore-users,admins",
    });
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (url) => ({
      ok: true,
      json: async () => String(url).endsWith("openid-configuration")
        ? { issuer: config.issuer, jwks_uri: "https://issuer.example/keys%2Fgroup/jwks?key=a%2Fb&key=x+y" }
        : { keys: [{ ...jwk, kid: "key-1", use: "sig", alg: "RS256" }] },
    }));
    const nowSeconds = 2_000_000_000;
    const claims = {
      iss: "https://issuer.example",
      aud: config.audience,
      iat: nowSeconds,
      exp: nowSeconds + 300,
      sub: "oidc-subject",
      client_id: "metriccore-mcp",
      scope: "openid metriccore:read metriccore:write",
      groups: ["metriccore-users"],
    };
    const accessToken = signToken(pair.privateKey, claims);

    const user = await verifyOidcAccessToken(accessToken, db, "GET", "/", { config, nowSeconds });
    expect(user.userId).toBeTruthy();
    expect(user.identity).toEqual({ issuer: claims.iss, subject: claims.sub });
    expect(user.authMethod).toBe("oidc_access_token");
    const repeated = await verifyOidcAccessToken(accessToken, db, "GET", "/", { config, nowSeconds });
    expect(repeated.userId).toBe(user.userId);
    const readOnly = signToken(pair.privateKey, { ...claims, scope: "metriccore:read" });
    for (const prefix of ["/api/coach", "/api/training"]) {
      expect(await verifyOidcAccessToken(readOnly, db, "GET", `${prefix}/masterplan`,
        { config, nowSeconds })).toMatchObject({ userId: user.userId });
      expect(await verifyOidcAccessToken(readOnly, db, "PUT", `${prefix}/masterplan`,
        { config, nowSeconds })).toBeNull();
    }
    expect(await verifyOidcAccessToken(accessToken, db, "GET", "/api/integrations/intervals/config", {
      config, nowSeconds,
    })).toBeNull();
    const intervalsReadToken = signToken(pair.privateKey, {
      ...claims,
      scope: "intervals:read",
    });
    expect(await verifyOidcAccessToken(intervalsReadToken, db, "GET",
      "/api/integrations/intervals/config", { config, nowSeconds })).toMatchObject({
      userId: user.userId,
    });
    expect(await verifyOidcAccessToken(intervalsReadToken, db, "POST",
      "/api/integrations/intervals/test", { config, nowSeconds })).toMatchObject({
      userId: user.userId,
    });
    expect(await verifyOidcAccessToken(intervalsReadToken, db, "GET", "/api/planner/ftp", {
      config, nowSeconds,
    })).toBeNull();
    const intervalsWriteToken = signToken(pair.privateKey, {
      ...claims,
      scope: "intervals:write",
    });
    expect(await verifyOidcAccessToken(intervalsWriteToken, db, "PUT",
      "/api/integrations/intervals/profile/ftp", { config, nowSeconds })).toMatchObject({
      userId: user.userId,
    });
    const bothWrites = signToken(pair.privateKey, { ...claims, scope: "metriccore:write intervals:write" });
    for (const suffix of ["", "/reconcile", "/delete", "/release"]) {
      const path = `/api/v2/sessions/plans/2026-01-01/sessions/ride/workout-sync${suffix}`;
      expect(await verifyOidcAccessToken(accessToken, db, "POST", path, { config, nowSeconds })).toBeNull();
      expect(await verifyOidcAccessToken(intervalsWriteToken, db, "POST", path, { config, nowSeconds })).toBeNull();
      expect(await verifyOidcAccessToken(bothWrites, db, "POST", path, { config, nowSeconds }))
        .toMatchObject({ userId: user.userId });
    }
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://issuer.example/keys%2Fgroup/jwks?key=a%2Fb&key=x+y",
      expect.objectContaining({ redirect: "error" }),
    );
  });

  test("rejects wrong audience, expired tokens, insufficient scopes, and disallowed groups", async () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = pair.publicKey.export({ format: "jwk" });
    const config = getOidcResourceConfig({
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    });
    jest.spyOn(global, "fetch").mockImplementation(async (url) => ({
      ok: true,
      json: async () => String(url).endsWith("openid-configuration")
        ? { issuer: config.issuer, jwks_uri: "https://issuer.example/jwks" }
        : { keys: [{ ...jwk, kid: "key-1", use: "sig", alg: "RS256" }] },
    }));
    const nowSeconds = 2_000_000_000;
    const claims = {
      iss: "https://issuer.example",
      aud: config.audience,
      iat: nowSeconds - 5,
      exp: nowSeconds + 30,
      sub: "oidc-subject",
      client_id: "metriccore-mcp",
      scope: "metriccore:read",
      groups: ["metriccore-users"],
    };
    expect(await verifyOidcAccessToken(signToken(pair.privateKey, { ...claims, aud: "other-api" }),
      db, "GET", "/", { config, nowSeconds })).toBeNull();
    expect(await verifyOidcAccessToken(signToken(pair.privateKey, { ...claims, exp: nowSeconds - 1 }),
      db, "GET", "/", { config, nowSeconds })).toBeNull();
    expect(await verifyOidcAccessToken(signToken(pair.privateKey, claims),
      db, "POST", "/", { config, nowSeconds })).toBeNull();
    expect(await verifyOidcAccessToken(signToken(pair.privateKey, { ...claims, groups: ["other"] }),
      db, "GET", "/", { config, nowSeconds })).toBeNull();
    expect(await verifyOidcAccessToken(signToken(pair.privateKey, { ...claims, nonce: "an-id-token-nonce" }),
      db, "GET", "/", { config, nowSeconds })).toBeNull();
  });

  test("logs only a fixed rejection category when OIDC diagnostics are explicitly enabled", async () => {
    const previous = process.env.METRICCORE_OIDC_DIAGNOSTICS;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const jwk = pair.publicKey.export({ format: "jwk" });
      const config = getOidcResourceConfig({
        METRICCORE_OIDC_ISSUER: "https://issuer.example",
        METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
        METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
        OIDC_ALLOWED_GROUPS: "allowed",
      });
      jest.spyOn(global, "fetch").mockImplementation(async (url) => ({
        ok: true,
        json: async () => String(url).endsWith("openid-configuration")
          ? { issuer: config.issuer, jwks_uri: "https://issuer.example/jwks" }
          : { keys: [{ ...jwk, kid: "key-1", use: "sig", alg: "RS256" }] },
      }));
      const claims = {
        iss: config.issuer, aud: config.audience, sub: "private-subject",
        client_id: "private-client", iat: 2_000_000_000, exp: 2_000_000_300,
        scope: "metriccore:read", groups: ["private-group"],
      };
      const token = signToken(pair.privateKey, claims);
      delete process.env.METRICCORE_OIDC_DIAGNOSTICS;
      expect(await verifyOidcAccessToken(token, db, "GET", "/", { config, nowSeconds: claims.iat })).toBeNull();
      expect(warn).not.toHaveBeenCalled();
      process.env.METRICCORE_OIDC_DIAGNOSTICS = "true";
      expect(await verifyOidcAccessToken(token, db, "GET", "/", { config, nowSeconds: claims.iat })).toBeNull();
      expect(warn).toHaveBeenCalledWith("[AUTH] OIDC access token rejected: group");
      expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private-");
    } finally {
      if (previous === undefined) delete process.env.METRICCORE_OIDC_DIAGNOSTICS;
      else process.env.METRICCORE_OIDC_DIAGNOSTICS = previous;
    }
  });

  test("never takes OIDC configuration from the request path argument", async () => {
    const fetchSpy = jest.spyOn(global, "fetch").mockRejectedValue(new Error("unexpected request"));
    try {
      const token = [{ alg: "RS256", kid: "key" }, {}, {}]
        .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
      const attacker = {
        config: { issuer: "https://attacker.example", jwksUri: "https://attacker.example/jwks" },
      };
      expect(await verifyOidcAccessToken(token, {}, "GET", attacker, { config: null })).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test.each([
    ["GET", "/dashboard", "metriccore:read"],
    ["GET", "/masterplan", "metriccore:read"],
    ["GET", "/masterplan/history", "metriccore:read"],
    ["PUT", "/masterplan", "metriccore:write"],
    ["GET", "/plans", "metriccore:read"],
    ["POST", "/plans/reload", "metriccore:write"],
    ["GET", "/plan/selection", "metriccore:read"],
    ["POST", "/plan/selection", "metriccore:write"],
  ])("enforces identical %s scope on training and legacy %s", (method, suffix, scope) => {
    expect(getRequiredScope(method, `/api/training${suffix}`)).toBe(scope);
    expect(getRequiredScope(method, `/api/coach${suffix}`)).toBe(scope);
  });

  test("uses dedicated health scopes for health routes", () => {
    expect(getRequiredScope("GET", "/api/v1/health/status")).toBe("health:read");
    expect(getRequiredScope("GET", "/api/v1/health/observations")).toBe("health:read");
    expect(getRequiredScope("GET", "/api/v1/health/daily-summary")).toBe("health:read");
    expect(getRequiredScope("PUT", "/api/v1/health/consent")).toBe("health:write");
    expect(getRequiredScope("POST", "/api/v1/health/observations/batch")).toBe("health:write");
    expect(getRequiredScope("DELETE", "/api/v1/health/providers/apple_health")).toBe("health:write");
  });

  test("requires explicit issuer, audience, JWKS URI, and group allowlist configuration", () => {
    expect(getOidcResourceConfig({})).toBeNull();
    const config = {
      METRICCORE_OIDC_ISSUER: "https://issuer.example",
      METRICCORE_OIDC_AUDIENCE: "https://api.example/metriccore",
    };
    expect(getOidcResourceConfig(config)).toBeNull();
    expect(getProtectedResourceMetadata(config)).toBeNull();
    expect(getOidcResourceConfig({ ...config, OIDC_ALLOWED_GROUPS: "metriccore-users" })).toBeNull();
    expect(getOidcResourceConfig({
      ...config, OIDC_ALLOWED_GROUPS: "metriccore-users",
      METRICCORE_OIDC_JWKS_URI: "https://other.example/jwks",
    })).toBeNull();
    expect(getProtectedResourceMetadata({
      ...config,
      METRICCORE_OIDC_JWKS_URI: "https://issuer.example/jwks",
      OIDC_ALLOWED_GROUPS: "metriccore-users",
    })).toEqual({
      resource: config.METRICCORE_OIDC_AUDIENCE,
      authorization_servers: [config.METRICCORE_OIDC_ISSUER],
      scopes_supported: [
        "metriccore:read", "metriccore:write", "health:read", "health:write",
        "intervals:read", "intervals:write",
      ],
      bearer_methods_supported: ["header"],
    });
  });
});

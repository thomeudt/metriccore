const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { resolveOrCreateIdentity } = require("../services/identityStore");
const { createBrowserSession, getBrowserSession } = require("../services/browserSession");

jest.mock("../config/auth", () => ({
  authenticateGoogleToken: jest.fn(async (token) => token === "valid-google-token"
    ? { payload: { iss: "https://accounts.google.com", sub: "new-google-sub" } }
    : null),
}));

const createAuthRouter = require("../routes/authRoutes");

describe("dual-auth account linking", () => {
  let db;
  let app;
  let cookie;
  let csrfToken;
  const previousSecret = process.env.METRICCORE_SESSION_SECRET;
  const secret = "test-only-session-secret-that-is-at-least-32-bytes-long";

  beforeEach(async () => {
    process.env.METRICCORE_SESSION_SECRET = secret;
    db = new sqlite3.Database(":memory:");
    await resolveOrCreateIdentity(db, {
      issuer: "https://issuer.example",
      subject: "oidc-subject",
      legacyUserId: "oidc-user",
    });
    const cookieHeaders = [];
    const fakeRequest = { secure: true, get: () => "https" };
    const fakeResponse = { append: (_name, value) => cookieHeaders.push(value) };
    await createBrowserSession(db, fakeRequest, fakeResponse, {
      userId: "oidc-user",
      issuer: "https://issuer.example",
      subject: "oidc-subject",
    }, { name: "OIDC User" }, { secret });
    cookie = cookieHeaders[0].split(";")[0];
    const session = await getBrowserSession(db, { headers: { cookie }, get: () => undefined }, { secret });
    csrfToken = session.csrfToken;
    app = express();
    app.use(express.json());
    app.use(createAuthRouter(db));
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
    if (previousSecret === undefined) delete process.env.METRICCORE_SESSION_SECRET;
    else process.env.METRICCORE_SESSION_SECRET = previousSecret;
  });

  test("requires both credentials and links the verified Google subject", async () => {
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({})
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject({
        linked: true,
        userId: "oidc-user",
        identity: { issuer: "https://accounts.google.com", subject: "new-google-sub" },
      }));
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .send({})
      .expect(401);
  });

  test("preserves the Google legacy ID when explicitly linking a legacy Google account", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
    `, (error) => error ? reject(error) : resolve()));

    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({})
      .expect(200)
      .expect(({ body }) => expect(body.userId).toBe("google_new-google-sub"));
  });

  test("does not reassign an OIDC identity when OIDC account data needs migration", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
      INSERT INTO actuals VALUES ('oidc-user', '2025-02-01');
    `, (error) => error ? reject(error) : resolve()));

    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({})
      .expect(409);
  });

  test("discards only the explicitly fingerprinted version-1 masterplan while preserving Google data", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
      CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL);
      INSERT INTO masterplan_versions VALUES ('oidc-user', 1, 'initial-oidc-plan');
      INSERT INTO masterplan_versions VALUES ('google_new-google-sub', 1, 'existing-google-plan');
    `, (error) => error ? reject(error) : resolve()));

    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({ discardMasterplanSha256: crypto.createHash("sha256").update("initial-oidc-plan").digest("hex") })
      .expect(200)
      .expect(({ body }) => expect(body.userId).toBe("google_new-google-sub"));

    const rows = await new Promise((resolve, reject) => db.all(
      "SELECT user_id, snapshot FROM masterplan_versions",
      (error, result) => error ? reject(error) : resolve(result),
    ));
    expect(rows).toEqual([{ user_id: "google_new-google-sub", snapshot: "existing-google-plan" }]);
    const session = await getBrowserSession(db, { headers: { cookie }, get: () => undefined }, { secret });
    expect(session.user.userId).toBe("google_new-google-sub");
  });

  test.each(["wrong fingerprint", "additional data", "multiple versions"])(
    "rejects discard and leaves all identities and data intact for %s",
    async (scenario) => {
      await new Promise((resolve, reject) => db.exec(`
        CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
        INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
        CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL);
        INSERT INTO masterplan_versions VALUES ('oidc-user', 1, 'initial-oidc-plan');
        ${scenario === "additional data" ? "INSERT INTO actuals VALUES ('oidc-user', '2025-02-01');" : ""}
        ${scenario === "multiple versions" ? "INSERT INTO masterplan_versions VALUES ('oidc-user', 2, 'newer-plan');" : ""}
      `, (error) => error ? reject(error) : resolve()));
      const fingerprint = crypto.createHash("sha256")
        .update(scenario === "wrong fingerprint" ? "other-plan" : "initial-oidc-plan").digest("hex");
      await request(app).post("/api/auth/link/google")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrfToken)
        .set("Authorization", "Bearer valid-google-token")
        .send({ discardMasterplanSha256: fingerprint })
        .expect(409);
      const row = await new Promise((resolve, reject) => db.get(
        "SELECT snapshot FROM masterplan_versions WHERE user_id = 'oidc-user' AND version = 1",
        (error, result) => error ? reject(error) : resolve(result),
      ));
      expect(row.snapshot).toBe("initial-oidc-plan");
      const session = await getBrowserSession(db, { headers: { cookie }, get: () => undefined }, { secret });
      expect(session.user.userId).toBe("oidc-user");
    },
  );

  test("rolls back masterplan deletion if identity reassignment fails", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
      CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL);
      INSERT INTO masterplan_versions VALUES ('oidc-user', 1, 'initial-oidc-plan');
      CREATE TRIGGER reject_identity_update BEFORE UPDATE ON external_identities
        BEGIN SELECT RAISE(ABORT, 'test rejection'); END;
    `, (error) => error ? reject(error) : resolve()));
    jest.spyOn(console, "error").mockImplementation(() => {});
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({ discardMasterplanSha256: crypto.createHash("sha256").update("initial-oidc-plan").digest("hex") })
      .expect(500);
    const row = await new Promise((resolve, reject) => db.get(
      "SELECT snapshot FROM masterplan_versions WHERE user_id = 'oidc-user'",
      (error, result) => error ? reject(error) : resolve(result),
    ));
    expect(row.snapshot).toBe("initial-oidc-plan");
    const session = await getBrowserSession(db, { headers: { cookie }, get: () => undefined }, { secret });
    expect(session.user.userId).toBe("oidc-user");
    jest.restoreAllMocks();
  });

  test("removes historical chat before linking and preserves the fingerprint protection", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE actuals (user_id TEXT NOT NULL, date TEXT NOT NULL);
      INSERT INTO actuals VALUES ('google_new-google-sub', '2025-01-01');
      CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL);
      INSERT INTO masterplan_versions VALUES ('oidc-user', 1, 'initial-oidc-plan');
      CREATE TABLE coach_conversations (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL);
      CREATE TABLE coach_messages (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES coach_conversations(id));
      INSERT INTO coach_conversations VALUES (1, 'oidc-user');
      INSERT INTO coach_messages VALUES (1, 1);
    `, (error) => error ? reject(error) : resolve()));
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({ discardMasterplanSha256: crypto.createHash("sha256").update("initial-oidc-plan").digest("hex") })
      .expect(200)
      .expect(({ body }) => expect(body.userId).toBe("google_new-google-sub"));
    const tables = await new Promise((resolve, reject) => db.all(
      "SELECT name FROM sqlite_master WHERE name IN ('coach_messages', 'coach_conversations')",
      (error, rows) => error ? reject(error) : resolve(rows),
    ));
    expect(tables).toEqual([]);
  });

  test("does not link if the chat migration fails", async () => {
    await new Promise((resolve, reject) => db.exec(`
      CREATE TABLE coach_conversations (id INTEGER PRIMARY KEY);
      CREATE TABLE other_data (conversation_id INTEGER REFERENCES coach_conversations(id));
    `, (error) => error ? reject(error) : resolve()));
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await request(app).post("/api/auth/link/google")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrfToken)
        .set("Authorization", "Bearer valid-google-token")
        .send({})
        .expect(500);
      const session = await getBrowserSession(db, { headers: { cookie }, get: () => undefined }, { secret });
      expect(session.user.userId).toBe("oidc-user");
      expect(log).toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  test("rejects malformed or unexpected linking inputs", async () => {
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrfToken)
      .set("Authorization", "Bearer valid-google-token")
      .send({ discardMasterplanSha256: "invalid" })
      .expect(400);
  });

  test("requires a valid CSRF token for a browser session", async () => {
    await request(app).post("/api/auth/link/google")
      .set("Cookie", cookie)
      .set("Authorization", "Bearer valid-google-token")
      .send({})
      .expect(403);
  });
});

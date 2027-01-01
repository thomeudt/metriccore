const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

describe("new installation session API integration", () => {
  let app;
  let db;
  let previousFlag;
  let previousCutover;
  let previousOrigin;

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => req.get("X-Test-User")
        ? { userId: req.get("X-Test-User"), authMethod: "oidc_browser" } : (res.sendStatus(401), null),
      requireCsrf: async (req, res) => req.get("X-Test-Csrf") === "valid"
        ? true : (res.sendStatus(403), false),
    }));
    jest.doMock("../services/openaiClient", () => ({}));
    previousFlag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    previousCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    previousOrigin = process.env.METRICCORE_WEB_ORIGIN;
    delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    process.env.METRICCORE_WEB_ORIGIN = "http://localhost:5173";
    const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
      app = this;
    });
    try {
      require("../server");
    } finally {
      listen.mockRestore();
    }
  });

  afterAll(async () => {
    await promisify(db.close.bind(db))();
    if (previousFlag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = previousFlag;
    if (previousCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = previousCutover;
    if (previousOrigin === undefined) delete process.env.METRICCORE_WEB_ORIGIN;
    else process.env.METRICCORE_WEB_ORIGIN = previousOrigin;
  });

  test("requires authentication and CSRF before accepting isolated session writes", async () => {
    const date = "2026-03-10";
    const day = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    const url = `/api/v2/sessions/actuals/${date}`;
    await request(app).get("/api/v2/sessions/capabilities").expect(401);
    await request(app).get("/api/session-policy").set("X-Test-User", "owner")
      .set("Origin", "http://localhost:5173").expect("Access-Control-Allow-Origin", "http://localhost:5173")
      .expect(200, { cutover_date: null, default_format: "v2" });
    const capabilities = await request(app).get("/api/v2/sessions/capabilities").set("X-Test-User", "owner").expect(200);
    expect(capabilities.body).toMatchObject({ cutover_date: null, default_format: "v2" });
    process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2090-01-01";
    await request(app).post("/api/actuals").set("X-Test-User", "owner").set("X-Test-Csrf", "valid")
      .send({ date }).expect(409).expect(({ body }) => expect(body.code).toBe("SESSION_V2_REQUIRED"));
    await request(app).put(`/api/v2/sessions/plans/${date}`).set("X-Test-User", "owner")
      .set("X-Test-Csrf", "valid").set("If-Match", "0")
      .send({ version: "DAY_PLAN v2", date, status: "planned", sessions: [] }).expect(200);
    delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    await request(app).put(url).send(day).expect(401);
    await request(app).put(url).set("X-Test-User", "owner").send(day).expect(403);
    const saved = await request(app).put(url).set("X-Test-User", "owner")
      .set("X-Test-Csrf", "valid").set("If-Match", "0").send(day).expect(200);
    expect(saved.body.day).toEqual(day);
    const other = await request(app).get(url).set("X-Test-User", "other").expect(200);
    expect(other.body).toEqual({ day: null, revision: 0 });
    const legacy = await request(app).get("/api/actuals").set("X-Test-User", "owner").expect(409);
    expect(legacy.body.code).toBe("SESSION_V2_UPGRADE_REQUIRED");
  });

  test("parses authenticated provider DELETE JSON after CSRF validation", async () => {
    const url = "/api/v1/health/providers/apple_health";
    const status = await request(app).get("/api/v1/health/status")
      .set("X-Test-User", "health-owner").expect(200);
    const payload = { confirmed: true, expected_sync_epoch: status.body.sync_epoch };
    await request(app).delete(url).send(payload).expect(401);
    await request(app).delete(url).set("X-Test-User", "health-owner").send(payload).expect(403);
    await request(app).delete(url).set("X-Test-User", "health-owner")
      .set("X-Test-Csrf", "valid").send(payload).expect(200)
      .expect(({ body }) => expect(body.deleted).toBe(true));
    await request(app).delete(url).set("X-Test-User", "health-owner")
      .set("X-Test-Csrf", "valid").set("Content-Type", "application/json").send("{").expect(400);
  });
});

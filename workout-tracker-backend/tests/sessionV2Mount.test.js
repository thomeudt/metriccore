const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

describe("experimental session API integration", () => {
  let app;
  let db;
  let previousFlag;

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    await promisify(db.exec.bind(db))(
      "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT NOT NULL, data TEXT NOT NULL)",
    );
    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => req.get("X-Test-User")
        ? { userId: req.get("X-Test-User") } : (res.sendStatus(401), null),
      requireCsrf: async (req, res) => req.get("X-Test-Csrf") === "valid"
        ? true : (res.sendStatus(403), false),
    }));
    jest.doMock("../services/openaiClient", () => ({}));
    previousFlag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = "true";
    const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
      app = this;
    });
    try {
      require("../server");
    } finally {
      listen.mockRestore();
      if (previousFlag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
      else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = previousFlag;
    }
  });

  afterAll(async () => {
    await promisify(db.close.bind(db))();
  });

  test("requires authentication and CSRF before accepting isolated session writes", async () => {
    const date = "2026-03-10";
    const day = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    const url = `/api/v2/sessions/actuals/${date}`;
    await request(app).get("/api/v2/sessions/capabilities").expect(401);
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
});

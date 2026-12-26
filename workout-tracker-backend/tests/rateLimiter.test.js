const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const createRateLimiter = require("../services/rateLimiter");

test("returns 429 after the configured request limit is reached", async () => {
  const app = express()
    .use(createRateLimiter({ limit: 1, windowMs: 60_000 }))
    .get("/limited", (_req, res) => res.sendStatus(204));

  await request(app).get("/limited").expect(204);
  await request(app).get("/limited").expect(429, { error: "Too many requests" });
});

describe("production API rate limiting", () => {
  let app;
  let db;

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    await promisify(db.exec.bind(db))(`
      CREATE TABLE measurements (
        id INTEGER PRIMARY KEY, user_id TEXT, date TEXT,
        weight_kg REAL, waist_narrow_cm REAL, navel_cm REAL
      );
      CREATE TABLE photos (
        id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, kind TEXT, path TEXT
      );
    `);
    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => req.get("X-Test-User")
        ? { userId: req.get("X-Test-User") } : (res.sendStatus(401), null),
    }));
    jest.doMock("../services/openaiClient", () => ({}));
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
  });

  test("normal API traffic remains available beyond the former global limit", async () => {
    for (let i = 0; i < 301; i++) {
      await request(app).get("/api/session-policy").set("X-Test-User", "owner").expect(200);
    }
    for (const path of ["/api/measurements", "/api/photos?date=2026-03-02", "/api/checkin/status?date=2026-03-02"]) {
      await request(app).get(path).set("X-Test-User", "owner").expect(200);
    }
    await request(app).get("/api/session-policy").expect(401);
  });

  test.each([
    ["../routes/measurementsRoutes", "/api/measurements"],
    ["../routes/photosRoutes", "/api/photos?date=2026-03-02"],
    ["../routes/checkinRoutes", "/api/checkin/status?date=2026-03-02"],
  ])("%s remains available beyond the former route limit", async (router, path) => {
    const isolatedApp = express().use(require(router)(db));
    for (let i = 0; i < 121; i++) {
      await request(isolatedApp).get(path).set("X-Test-User", "owner").expect(200);
    }
  });

  test("authentication requests remain rate limited", async () => {
    for (let i = 0; i < 30; i++) await request(app).get("/auth/config").expect(200);
    await request(app).get("/auth/config").expect(429);
    for (let i = 0; i < 30; i++) await request(app).post("/api/auth/link/google").expect(401);
    await request(app).post("/api/auth/link/google").expect(429);
  });
});

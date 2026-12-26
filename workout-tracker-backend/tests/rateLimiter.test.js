const express = require("express");
const request = require("supertest");
const createRateLimiter = require("../services/rateLimiter");

jest.mock("../config/auth", () => ({
  requireUser: async (_req, res) => {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  },
}));

const createMeasurementsRouter = require("../routes/measurementsRoutes");
const createPhotosRouter = require("../routes/photosRoutes");
const createCheckinRouter = require("../routes/checkinRoutes");

function appWithRouters() {
  const db = { get() {}, all() {} };
  return express()
    .use("/api", createRateLimiter({ limit: 300 }))
    .use(createMeasurementsRouter(db))
    .use(createPhotosRouter(db))
    .use(createCheckinRouter(db))
    .get("/api/actuals", (_req, res) => res.sendStatus(204));
}

test("returns 429 after the configured request limit is reached", async () => {
  const app = express()
    .use(createRateLimiter({ limit: 1, windowMs: 60_000 }))
    .get("/limited", (_req, res) => res.sendStatus(204));

  await request(app).get("/limited").expect(204);
  await request(app).get("/limited").expect(429, { error: "Too many requests" });
});

test("the shared API limit still applies to unrelated routes", async () => {
  const app = appWithRouters();
  for (let i = 0; i < 300; i++) await request(app).get("/api/actuals").expect(204);
  await request(app).get("/api/actuals").expect(429, { error: "Too many requests" });
});

test.each([
  ["/api/measurements", "delete", "/api/measurements/2030-01-05", "/api/measurements-extra"],
  ["/api/photos", "get", "/api/photos/1/content", "/api/photos-extra"],
  ["/api/checkin/status", "get", "/api/checkin/status", "/api/checkin-extra"],
])("%s uses its own limit without counting unrelated routes", async (path, method, nested, lookalike) => {
  const app = appWithRouters().get(lookalike, (_req, res) => res.sendStatus(204));

  for (let i = 0; i < 120; i++) await request(app).get("/api/actuals").expect(204);
  for (let i = 0; i < 120; i++) await request(app).get(path).expect(401);
  await request(app)[method](nested).expect(429, { error: "Too many requests" });
  await request(app).get("/api/actuals").expect(204);
  await request(app).get(lookalike).expect(204);

  const other = path.startsWith("/api/measurements") ? "/api/photos" : "/api/measurements";
  await request(app).get(other).expect(401);
});

const express = require("express");
const request = require("supertest");
const createRateLimiter = require("../services/rateLimiter");

test("returns 429 after the configured request limit is reached", async () => {
  const app = express()
    .use(createRateLimiter({ limit: 1, windowMs: 60_000 }))
    .get("/limited", (_req, res) => res.sendStatus(204));

  await request(app).get("/limited").expect(204);
  await request(app).get("/limited").expect(429, { error: "Too many requests" });
});

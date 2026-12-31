const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3").verbose();

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Deny")
    ? (res.sendStatus(401), null)
    : { userId: req.get("X-User") || "synthetic-a", authMethod: "oidc_access_token", scopes: ["health:read", "health:write"] },
}));

const createHealthRouter = require("../routes/healthRoutes");

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function (error) {
    if (error) return reject(error);
    resolve(this);
  }));
}

describe("health observations v1", () => {
  let db;
  let app;

  beforeEach(async () => {
    db = new sqlite3.Database(":memory:");
    app = express();
    app.use(express.json({ limit: "64kb" }));
    app.use(createHealthRouter(db));
  });

  afterEach(async () => {
    await new Promise((resolve) => db.close(resolve));
  });

  async function status(user = "synthetic-a") {
    return request(app).get("/api/v1/health/status").set("X-User", user).expect(200);
  }

  test("disabled consent is the default and independent coaching sharing is retained", async () => {
    const initial = await status();
    expect(initial.body).toMatchObject({
      provider: "apple_health",
      connected: false,
      upload_enabled: false,
      coaching_share_enabled: false,
    });
    expect(initial.body.sync_epoch).toMatch(/^[a-f0-9-]{36}$/);

    await request(app).put("/api/v1/health/consent")
      .set("X-User", "synthetic-a")
      .send({ provider: "apple_health", upload_enabled: true })
      .expect(200)
      .expect(({ body }) => {
        expect(body.upload_enabled).toBe(true);
        expect(body.coaching_share_enabled).toBe(false);
      });
    const shared = await request(app).put("/api/v1/health/consent")
      .set("X-User", "synthetic-a")
      .send({ provider: "apple_health", coaching_share_enabled: true })
      .expect(200);
    expect(shared.body.upload_enabled).toBe(true);
    expect(shared.body.coaching_share_enabled).toBe(true);
  });

  test("imports a bounded batch transactionally and rejects replay conflicts", async () => {
    const initial = await status();
    await request(app).put("/api/v1/health/consent")
      .set("X-User", "synthetic-a")
      .send({ provider: "apple_health", upload_enabled: true })
      .expect(200);
    const epoch = (await status()).body.sync_epoch;
    const observation = {
      external_id: "synthetic-hrv-1",
      metric: "hrv_sdnn",
      start_at: "2027-01-03T05:30:00Z",
      end_at: "2027-01-03T05:30:00Z",
      timezone: "Europe/Berlin",
      value: 48,
      unit: "ms",
      source: { name: "Synthetic Watch", bundle_identifier: "synthetic.bundle", version: null },
    };
    const body = {
      schema_version: "1.0",
      provider: "apple_health",
      sync_epoch: epoch,
      events: [{ operation: "upsert", observation }],
    };
    const saved = await request(app).post("/api/v1/health/observations/batch")
      .set("X-User", "synthetic-a")
      .send(body).expect(200);
    expect(saved.body.acknowledgements).toEqual([
      { operation: "upsert", external_id: "synthetic-hrv-1", status: "upserted" },
    ]);
    await request(app).post("/api/v1/health/observations/batch")
      .set("X-User", "synthetic-a")
      .send(body).expect(200)
      .expect(({ body: replay }) => {
        expect(replay.acknowledgements[0].status).toBe("identical");
      });
    await request(app).post("/api/v1/health/observations/batch")
      .set("X-User", "synthetic-a")
      .send({ ...body, events: [{ operation: "upsert", observation: { ...observation, value: 49 } }] })
      .expect(409)
      .expect(({ body: conflict }) => {
        expect(conflict.code).toBe("CONFLICTING_HEALTH_OBSERVATION");
        expect(conflict.external_id).toBe("synthetic-hrv-1");
      });
  });

  test("rejects invalid, oversized and outdated batches", async () => {
    const initial = await status();
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    await request(app).post("/api/v1/health/observations/batch")
      .send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{
          operation: "upsert",
          observation: {
            external_id: "bad-unit", metric: "hrv_sdnn",
            start_at: "2027-01-03T05:30:00Z", end_at: "2027-01-03T05:30:00Z",
            timezone: "Europe/Berlin", value: 48, unit: "kg",
            source: { name: "Synthetic", bundle_identifier: "synthetic.bundle", version: null },
          },
        }],
      }).expect(400);
    await request(app).post("/api/v1/health/observations/batch")
      .send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: "outdated",
        events: [{ operation: "delete", external_id: "x" }],
      }).expect(409);
    const events = Array.from({ length: 101 }, (_, index) => ({
      operation: "delete", external_id: `sample-${index}`,
    }));
    await request(app).post("/api/v1/health/observations/batch")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch, events })
      .expect(400);
  });

  test("deletion tombstones prevent resurrection and provider deletion rotates epoch", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    let epoch = (await status()).body.sync_epoch;
    const observation = {
      external_id: "sleep-1", metric: "sleep_analysis",
      start_at: "2027-01-03T23:00:00Z", end_at: "2027-01-04T07:00:00Z",
      timezone: "Europe/Berlin", category: "asleep_deep",
      source: { name: "Synthetic", bundle_identifier: "synthetic.bundle", version: null },
    };
    await request(app).post("/api/v1/health/observations/batch")
      .send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{ operation: "upsert", observation }],
      }).expect(200);
    await request(app).post("/api/v1/health/observations/batch")
      .send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{ operation: "delete", external_id: "sleep-1" }],
      }).expect(200);
    await request(app).post("/api/v1/health/observations/batch")
      .send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{ operation: "upsert", observation }],
      }).expect(409)
      .expect(({ body }) => expect(body.code).toBe("DELETED_OBSERVATION"));

    epoch = (await status()).body.sync_epoch;
    await request(app).delete("/api/v1/health/providers/apple_health")
      .send({ confirmed: true, expected_sync_epoch: epoch }).expect(200)
      .expect(({ body }) => {
        expect(body.deleted).toBe(true);
        expect(body.upload_enabled).toBe(false);
      });
    const deleted = await status();
    expect(deleted.body.sync_epoch).not.toBe(epoch);
  });

  test("isolates observations, supports filtering and derives daily summaries", async () => {
    await request(app).put("/api/v1/health/consent")
      .set("X-User", "synthetic-a")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status("synthetic-a")).body.sync_epoch;
    const events = [
      {
        operation: "upsert",
        observation: {
          external_id: "hrv-a", metric: "hrv_sdnn",
          start_at: "2027-01-03T05:30:00Z", end_at: "2027-01-03T05:30:00Z",
          timezone: "Europe/Berlin", value: 48, unit: "ms",
          source: { name: "Synthetic Watch", bundle_identifier: "synthetic.watch", version: null },
        },
      },
      {
        operation: "upsert",
        observation: {
          external_id: "hrv-b", metric: "hrv_sdnn",
          start_at: "2027-01-03T06:30:00Z", end_at: "2027-01-03T06:30:00Z",
          timezone: "Europe/Berlin", value: 52, unit: "ms",
          source: { name: "Synthetic Watch", bundle_identifier: "synthetic.watch", version: null },
        },
      },
      {
        operation: "upsert",
        observation: {
          external_id: "sleep-a", metric: "sleep_analysis",
          start_at: "2027-01-02T22:30:00Z", end_at: "2027-01-03T06:30:00Z",
          timezone: "Europe/Berlin", category: "asleep_deep",
          source: { name: "Synthetic Watch", bundle_identifier: "synthetic.watch", version: null },
        },
      },
    ];
    await request(app).post("/api/v1/health/observations/batch")
      .set("X-User", "synthetic-a")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch, events })
      .expect(200);

    const a = await request(app).get("/api/v1/health/observations")
      .set("X-User", "synthetic-a").query({ metric: "hrv_sdnn", limit: 1 }).expect(200);
    expect(a.body.items).toHaveLength(1);
    expect(a.body.next_cursor).toBeTruthy();
    const other = await request(app).get("/api/v1/health/observations")
      .set("X-User", "synthetic-b").query({ metric: "hrv_sdnn" }).expect(200);
    expect(other.body.items).toEqual([]);
    const summary = await request(app).get("/api/v1/health/daily-summary")
      .set("X-User", "synthetic-a")
      .query({ from: "2027-01-03", to: "2027-01-03", timezone: "Europe/Berlin" }).expect(200);
    const hrv = summary.body.items[0].measurements.find((item) => item.metric === "hrv_sdnn");
    expect(hrv).toMatchObject({ value: 50, unit: "ms", aggregation_method: "median", observation_count: 2 });
  });

  test("cross-user provider deletion does not affect another user", async () => {
    for (const user of ["a", "b"]) {
      await request(app).put("/api/v1/health/consent").set("X-User", user)
        .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    }
    const epochA = (await status("a")).body.sync_epoch;
    const epochB = (await status("b")).body.sync_epoch;
    await request(app).delete("/api/v1/health/providers/apple_health").set("X-User", "a")
      .send({ confirmed: true, expected_sync_epoch: epochA }).expect(200);
    expect((await status("b")).body.sync_epoch).toBe(epochB);
  });
});

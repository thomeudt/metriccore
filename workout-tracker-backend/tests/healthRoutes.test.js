const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3").verbose();
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Deny")
    ? (res.sendStatus(401), null)
    : {
      userId: req.get("X-User") || "synthetic-a",
      authMethod: req.get("X-Auth-Method") || "oidc_access_token",
      scopes: req.get("X-Scopes") === undefined
        ? ["health:read", "health:write"] : req.get("X-Scopes").split(" "),
    },
}));

const createHealthRouter = require("../routes/healthRoutes");
const { dailySummary } = require("../services/healthObservationStore");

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

  test("requires health scopes for access tokens while allowing browser sessions", async () => {
    const routes = [
      ["get", "/api/v1/health/status"],
      ["get", "/api/v1/health/preferences"],
      ["put", "/api/v1/health/preferences"],
      ["get", "/api/v1/health/observations"],
      ["get", "/api/v1/health/daily-summary"],
      ["put", "/api/v1/health/consent"],
      ["post", "/api/v1/health/observations/batch"],
      ["delete", "/api/v1/health/providers/apple_health"],
    ];
    for (const [method, path] of routes) {
      await request(app)[method](path).set("X-Auth-Method", "google").expect(403);
      await request(app)[method](path).set("X-Scopes",
        method === "get" ? "health:write" : "health:read").expect(403);
    }
    await request(app).get("/api/v1/health/status")
      .set("X-Auth-Method", "oidc_browser").set("X-Scopes", "").expect(200);
    await request(app).put("/api/v1/health/consent")
      .set("X-Auth-Method", "oidc_browser").set("X-Scopes", "")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    await request(app).get("/api/v1/health/status").set("X-Scopes", "health:read").expect(200);
    await request(app).head("/api/v1/health/status").set("X-Scopes", "health:read").expect(200);
    await request(app).head("/api/v1/health/status").set("X-Scopes", "health:write").expect(403);
    await request(app).put("/api/v1/health/consent").set("X-Scopes", "health:write")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
  });

  test("requires the provider on consent updates without rotating the epoch", async () => {
    const before = (await status()).body.sync_epoch;
    await request(app).put("/api/v1/health/consent").send({}).expect(400);
    await request(app).put("/api/v1/health/consent").send({ upload_enabled: true }).expect(400);
    expect((await status()).body.sync_epoch).toBe(before);
  });

  test("preserves independent concurrent consent changes", async () => {
    const before = (await status()).body.sync_epoch;
    const results = await Promise.all([
      request(app).put("/api/v1/health/consent")
        .send({ provider: "apple_health", upload_enabled: true }),
      request(app).put("/api/v1/health/consent")
        .send({ provider: "apple_health", coaching_share_enabled: true }),
    ]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    expect(results[0].body.sync_epoch).not.toBe(results[1].body.sync_epoch);
    const after = (await status()).body;
    expect(after).toMatchObject({ upload_enabled: true, coaching_share_enabled: true });
    expect(after.sync_epoch).not.toBe(before);
  });

  test("serializes concurrent batches and provider deletions", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    const responses = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      request(app).post("/api/v1/health/observations/batch").send({
        schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{ operation: "delete", external_id: `concurrent-${index}` }],
      })));
    expect(responses.map((response) => response.status)).toEqual(Array(10).fill(200));
    const deletions = await Promise.all(Array.from({ length: 2 }, () =>
      request(app).delete("/api/v1/health/providers/apple_health")
        .send({ confirmed: true, expected_sync_epoch: epoch })));
    expect(deletions.map((response) => response.status).sort()).toEqual([200, 409]);
  });

  test("commits concurrent health transactions on a file-backed database", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "health-transactions-"));
    const fileDb = new sqlite3.Database(path.join(directory, "test.sqlite"));
    const fileApp = express();
    fileApp.use(express.json());
    fileApp.use(createHealthRouter(fileDb));
    try {
      const updates = await Promise.all([
        request(fileApp).put("/api/v1/health/consent")
          .send({ provider: "apple_health", upload_enabled: true }),
        request(fileApp).put("/api/v1/health/consent")
          .send({ provider: "apple_health", coaching_share_enabled: true }),
      ]);
      expect(updates.map((result) => result.status)).toEqual([200, 200]);
      const consent = await request(fileApp).get("/api/v1/health/status").expect(200);
      expect(consent.body).toMatchObject({ upload_enabled: true, coaching_share_enabled: true });
      const results = await Promise.all(Array.from({ length: 3 }, (_, index) =>
        request(fileApp).post("/api/v1/health/observations/batch").send({
          schema_version: "1.0", provider: "apple_health", sync_epoch: consent.body.sync_epoch,
          events: [{ operation: "delete", external_id: `file-${index}` }],
        })));
      expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
      const rows = await new Promise((resolve, reject) => fileDb.all(
        "SELECT external_id FROM health_observation_tombstones ORDER BY external_id",
        (error, records) => error ? reject(error) : resolve(records)));
      expect(rows.map((row) => row.external_id)).toEqual(["file-0", "file-1", "file-2"]);
    } finally {
      await new Promise((resolve, reject) => fileDb.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test("orders sleep timestamps by instant when offsets differ", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    const source = { name: "Synthetic", bundle_identifier: "synthetic" };
    const samples = [
      { external_id: "early", start_at: "2027-01-03T02:00:00+14:00", end_at: "2027-01-03T05:00:00+14:00" },
      { external_id: "late", start_at: "2027-01-03T01:00:00Z", end_at: "2027-01-03T04:00:00Z" },
    ].map((sample) => ({ operation: "upsert", observation: {
      ...sample, metric: "sleep_analysis", category: "asleep_deep", source,
    } }));
    await request(app).post("/api/v1/health/observations/batch")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch, events: samples })
      .expect(200);
    const summary = await dailySummary(db, "synthetic-a", "apple_health",
      { from: "2027-01-03", to: "2027-01-03", timezone: "Pacific/Kiritimati" },
      new Date("2027-01-04T15:00:00Z"));
    expect(summary.items[0].measurements.find((item) => item.window_type === "calendar_day"))
      .toMatchObject({ latest_measurement_at: "2027-01-03T04:00:00Z", stale: false });
  });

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

  test("rejects impossible dates in either timestamp while accepting leap days", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    const observation = {
      external_id: "date", metric: "hrv_sdnn",
      start_at: "2028-02-29T05:30:00Z", end_at: "2028-02-29T05:30:00Z",
      value: 48, unit: "ms", source: { name: "Synthetic", bundle_identifier: "synthetic" },
    };
    const send = (sample) => request(app).post("/api/v1/health/observations/batch")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: [{ operation: "upsert", observation: sample }] });
    await send({ ...observation, start_at: "2027-02-30T05:30:00Z" }).expect(400);
    await send({ ...observation, end_at: "2028-02-30T05:30:00Z" }).expect(400);
    await send(observation).expect(200);
  });

  test("paginates newest imports first without changing the default order", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    const events = Array.from({ length: 12 }, (_, index) => ({
      operation: "upsert",
      observation: {
        external_id: `sample-${index}`, metric: "hrv_sdnn",
        start_at: "2027-01-03T05:30:00Z", end_at: "2027-01-03T05:30:00Z",
        value: index, unit: "ms", source: { name: "Synthetic", bundle_identifier: "synthetic" },
      },
    }));
    await request(app).post("/api/v1/health/observations/batch")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch, events }).expect(200);
    const first = await request(app).get("/api/v1/health/observations")
      .query({ limit: 10, order: "desc" }).expect(200);
    expect(first.body.items.map((item) => item.external_id))
      .toEqual(Array.from({ length: 10 }, (_, index) => `sample-${11 - index}`));
    const second = await request(app).get("/api/v1/health/observations")
      .query({ limit: 10, order: "desc", cursor: first.body.next_cursor }).expect(200);
    expect(second.body.items.map((item) => item.external_id)).toEqual(["sample-1", "sample-0"]);
    expect(second.body.next_cursor).toBeNull();
    const ascending = await request(app).get("/api/v1/health/observations").query({ limit: 1 }).expect(200);
    expect(ascending.body.items[0].external_id).toBe("sample-0");
    await request(app).get("/api/v1/health/observations").query({ order: "invalid" }).expect(400);
  });

  test("bounds summary ranges before reading observations", async () => {
    await request(app).get("/api/v1/health/daily-summary")
      .query({ from: "1900-01-01", to: "9999-12-31", timezone: "UTC" }).expect(400);
    await request(app).get("/api/v1/health/daily-summary")
      .query({ from: "2024-01-01", to: "2024-12-31", timezone: "UTC" }).expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(366));
    await request(app).get("/api/v1/health/daily-summary")
      .query({ from: "2024-01-01", to: "2025-01-01", timezone: "UTC" }).expect(400);
    await request(app).get("/api/v1/health/daily-summary")
      .query({ from: "9999-12-31", to: "9999-12-31", timezone: "UTC" }).expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(1));
  });

  test("includes timezone boundary and previous-evening sleep and marks old medians stale", async () => {
    await request(app).put("/api/v1/health/consent")
      .send({ provider: "apple_health", upload_enabled: true }).expect(200);
    const epoch = (await status()).body.sync_epoch;
    const source = { name: "Synthetic", bundle_identifier: "synthetic" };
    const samples = [
      { external_id: "hrv", metric: "hrv_sdnn", start_at: "2027-01-04T07:30:00Z",
        end_at: "2027-01-04T07:30:00Z", value: 48, unit: "ms", source },
      { external_id: "hrv-offset", metric: "hrv_sdnn", start_at: "2027-01-03T23:59:00+14:00",
        end_at: "2027-01-03T23:59:00+14:00", value: 52, unit: "ms", source },
      { external_id: "respiratory", metric: "respiratory_rate", start_at: "2027-01-03T01:00:00-08:00",
        end_at: "2027-01-03T01:00:00-08:00", value: 14, unit: "breaths/min", source },
      { external_id: "sleep", metric: "sleep_analysis", start_at: "2027-01-03T02:30:00Z",
        end_at: "2027-01-03T04:30:00Z", category: "asleep_deep", source },
      { external_id: "east", metric: "body_mass", start_at: "2027-01-02T10:30:00Z",
        end_at: "2027-01-02T10:30:00Z", value: 70, unit: "kg", source },
      { external_id: "dst", metric: "sleep_analysis", start_at: "2027-03-14T08:00:00Z",
        end_at: "2027-03-14T11:00:00Z", category: "asleep_deep", source },
    ];
    await request(app).post("/api/v1/health/observations/batch")
      .send({ schema_version: "1.0", provider: "apple_health", sync_epoch: epoch,
        events: samples.map((observation) => ({ operation: "upsert", observation })) }).expect(200);
    const query = { from: "2027-01-03", to: "2027-01-03", timezone: "America/Los_Angeles" };
    const summary = await dailySummary(db, "synthetic-a", "apple_health", query, new Date("2027-01-06T00:00:00Z"));
    const measurements = summary.items[0].measurements;
    expect(measurements.find((item) => item.metric === "hrv_sdnn")).toMatchObject({
      value: 50, stale: true, latest_measurement_at: "2027-01-04T07:30:00Z",
    });
    expect(measurements.find((item) => item.metric === "respiratory_rate")).toMatchObject({ value: 14, stale: true });
    expect(measurements.find((item) => item.window_type === "overnight")).toMatchObject({ value: 2 });
    const fresh = await dailySummary(db, "synthetic-a", "apple_health", query, new Date("2027-01-04T08:00:00Z"));
    expect(fresh.items[0].measurements.find((item) => item.metric === "hrv_sdnn").stale).toBe(false);
    expect(fresh.items[0].measurements.find((item) => item.metric === "respiratory_rate").stale).toBe(false);
    const east = await dailySummary(db, "synthetic-a", "apple_health",
      { from: "2027-01-03", to: "2027-01-03", timezone: "Pacific/Kiritimati" });
    expect(east.items[0].measurements.find((item) => item.metric === "body_mass")).toMatchObject({ value: 70 });
    const dst = await dailySummary(db, "synthetic-a", "apple_health",
      { from: "2027-03-14", to: "2027-03-14", timezone: "America/Los_Angeles" });
    expect(dst.items[0].measurements.find((item) => item.window_type === "calendar_day"))
      .toMatchObject({ value: 3, window_start: "2027-03-14T08:00:00.000Z",
        window_end: "2027-03-15T07:00:00.000Z" });
  });
});

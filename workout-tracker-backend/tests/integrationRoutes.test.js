const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    const userId = req.get("X-Test-User");
    return userId ? { userId } : (res.sendStatus(401), null);
  },
}));

const createIntegrationRouter = require("../routes/integrationRoutes");
const { ensureIntegrationSchema } = require("../services/integrationConfigStore");

describe("per-user encrypted Intervals.icu integration", () => {
  let db;
  let app;
  let fetchImpl;
  const previousKey = process.env.METRICCORE_INTEGRATION_ENCRYPTION_KEY;

  beforeEach(async () => {
    process.env.METRICCORE_INTEGRATION_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    db = new sqlite3.Database(":memory:");
    await ensureIntegrationSchema(db);
    fetchImpl = jest.fn(async () => ({ ok: true, status: 200 }));
    app = express();
    app.use(express.json());
    app.use(createIntegrationRouter(db, { fetchImpl }));
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
    if (previousKey === undefined) delete process.env.METRICCORE_INTEGRATION_ENCRYPTION_KEY;
    else process.env.METRICCORE_INTEGRATION_ENCRYPTION_KEY = previousKey;
  });

  test("stores credentials encrypted, returns metadata only, and isolates users", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200)
      .expect(({ body }) => expect(body).toEqual({
        connected: true, athleteId: "athlete-1", workoutType: "WORKOUT",
      }));

    const owner = await request(app).get("/api/integrations/intervals")
      .set("X-Test-User", "owner").expect(200);
    expect(owner.body).toMatchObject({ connected: true, athleteId: "athlete-1", encryptionConfigured: true });
    expect(JSON.stringify(owner.body)).not.toContain("secret-api-key");
    await request(app).get("/api/integrations/intervals").set("X-Test-User", "other")
      .expect(200).expect(({ body }) => expect(body.connected).toBe(false));
    await request(app).get("/api/integrations/intervals/config").set("X-Test-User", "other")
      .expect(200).expect(({ body }) => expect(body).toEqual({ connected: false }));
    await request(app).get("/api/integrations/intervals/config").set("X-Test-User", "owner")
      .expect(200).expect(({ body }) => expect(body).toEqual({
        connected: true, athlete_id: "athlete-1", workout_type: "WORKOUT",
      }));

    const row = await new Promise((resolve, reject) => db.get(
      "SELECT encrypted_api_key FROM user_integrations WHERE user_id = 'owner'",
      (error, result) => error ? reject(error) : resolve(result),
    ));
    expect(row.encrypted_api_key).not.toContain("secret-api-key");
  });

  test("reads a missing FTP only when requested, without changing stored data", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    fetchImpl.mockImplementation(async (url) => ({
      ok: true, status: 200,
      json: async () => url.endsWith("/sport-settings/Ride")
        ? { id: 5, indoor_ftp: 200 }
        : { weight: 75 },
    }));
    const all = promisify(db.all.bind(db));
    const before = (await all("SELECT total_changes() AS n"))[0].n;
    await request(app).get("/api/integrations/intervals/profile").set("X-Test-User", "owner").expect(502);
    await request(app).get("/api/integrations/intervals/profile?allow_missing_ftp=false")
      .set("X-Test-User", "owner").expect(502);
    await request(app).get("/api/integrations/intervals/profile?allow_missing_ftp=true")
      .set("X-Test-User", "owner").expect(200)
      .expect(({ body }) => expect(body.profile).toMatchObject({ ftp: null, indoor_ftp: 200 }));
    expect((await all("SELECT total_changes() AS n"))[0].n).toBe(before);
  });

  test("reads an absent integration schema without creating it", async () => {
    await promisify(db.run.bind(db))("DROP TABLE user_integrations");
    const all = promisify(db.all.bind(db));
    await request(app).get("/api/integrations/intervals/config").set("X-Test-User", "new")
      .expect(200).expect(({ body }) => expect(body.connected).toBe(false));
    expect(await all("SELECT name FROM sqlite_master WHERE name='user_integrations'")).toEqual([]);
  });

  test("tests the saved connection only against Intervals.icu and never returns the key", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    const response = await request(app).post("/api/integrations/intervals/test")
      .set("X-Test-User", "owner").send({}).expect(200);

    expect(response.body).toEqual({ connected: true, athleteId: "athlete-1" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://intervals.icu/api/v1/athlete/athlete-1",
      expect.objectContaining({
        headers: {
          Authorization: `Basic ${Buffer.from("API_KEY:secret-api-key").toString("base64")}`,
          Accept: "application/json",
        },
      }),
    );
    expect(JSON.stringify(response.body)).not.toContain("secret-api-key");
  });

  test("rejects malformed configuration and supports disconnect", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "https://attacker.example", apiKey: "key" }).expect(400);
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "key" }).expect(200);
    await request(app).delete("/api/integrations/intervals").set("X-Test-User", "owner").expect(200);
    await request(app).get("/api/integrations/intervals").set("X-Test-User", "owner")
      .expect(200).expect(({ body }) => expect(body.connected).toBe(false));
  });

  test.each(["WORKOUT", "NOTE"])("creates an Intervals event with the %s category and ZWO file", async (workoutType) => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({
        athleteId: "athlete-1",
        apiKey: "secret-api-key",
        workoutType,
      }).expect(200);
    fetchImpl.mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ id: 77, api_key: "secret-api-key" }),
    });

    const response = await request(app).post("/api/integrations/intervals/events")
      .set("X-Test-User", "owner")
      .send({ uid: "workout-77", date: "2026-12-24", name: "Test", zwo_xml: "<workout/>" })
      .expect(200);
    expect(response.body).toEqual({ id: 77 });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://intervals.icu/api/v1/athlete/athlete-1/events?upsertOnUid=false");
    expect(JSON.parse(options.body)).toEqual({
      uid: "workout-77",
      start_date_local: "2026-12-24T00:00:00",
      name: "Test",
      category: workoutType,
      type: "Ride",
      filename: "workout.zwo",
      file_contents: "<workout/>",
    });
    expect(JSON.stringify(response.body)).not.toContain("secret-api-key");
  });

  test("opt-in UID upsert reconciles a lost response and isolates athletes", async () => {
    for (const [user, athleteId] of [["owner", "athlete-1"], ["other", "athlete-2"]]) {
      await request(app).put("/api/integrations/intervals").set("X-Test-User", user)
        .send({ athleteId, apiKey: "secret-api-key" }).expect(200);
    }
    const events = new Map();
    let responseLost = true;
    fetchImpl.mockImplementation(async (url, options) => {
      const providerUrl = new URL(url);
      expect(providerUrl.searchParams.get("upsertOnUid")).toBe("true");
      const body = JSON.parse(options.body);
      const key = `${providerUrl.pathname}:${body.uid}`;
      const id = events.get(key)?.id ?? events.size + 1;
      events.set(key, { id, ...body });
      if (responseLost) {
        responseLost = false;
        throw new Error("response lost after provider commit");
      }
      return { ok: true, status: 200, json: async () => ({ id }) };
    });
    const post = (user, xml) => request(app).post("/api/integrations/intervals/events?upsert=true")
      .set("X-Test-User", user)
      .send({ uid: "stable", date: "2026-12-24", name: "Test", zwo_xml: xml });

    await post("owner", "<workout/>").expect(502);
    await post("owner", "<workout/>").expect(200)
      .expect(({ body }) => expect(body.id).toBe(1));
    await post("owner", "<workout>updated</workout>").expect(200)
      .expect(({ body }) => expect(body.id).toBe(1));
    await post("other", "<workout/>").expect(200)
      .expect(({ body }) => expect(body.id).toBe(2));
    expect(events.size).toBe(2);
    expect(events.get("/api/v1/athlete/athlete-1/events:stable").file_contents)
      .toBe("<workout>updated</workout>");
  });

  test("rejects malformed upsert parameters before contacting Intervals", async () => {
    for (const query of ["upsert=maybe", "upsert=true&upsert=false", "upsert=true&extra=1"]) {
      await request(app).post(`/api/integrations/intervals/events?${query}`)
        .set("X-Test-User", "owner")
        .send({ uid: "stable", date: "2026-12-24", name: "Test", zwo_xml: "<workout/>" })
        .expect(400);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test.each(["RACE", "OTHER"])("rejects ambiguous %s category without making an upstream request", async (workoutType) => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key", workoutType }).expect(200);
    await request(app).post("/api/integrations/intervals/events")
      .set("X-Test-User", "owner")
      .send({ uid: "workout-77", date: "2026-12-24", name: "Test", zwo_xml: "<workout/>" })
      .expect(400)
      .expect(({ body }) => expect(body.error).toContain("cannot be mapped"));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("reports the upstream status without exposing the provider response", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    fetchImpl.mockResolvedValue({ ok: false, status: 422 });
    await request(app).post("/api/integrations/intervals/events")
      .set("X-Test-User", "owner")
      .send({ uid: "workout-77", date: "2026-12-24", name: "Test", zwo_xml: "<workout/>" })
      .expect(502)
      .expect(({ body }) => expect(body).toEqual({
        error: "Intervals.icu request failed", upstream_status: 422,
      }));
  });

  test("rejects malformed ids, dates, query parameters, and bodies before contacting Intervals", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    await request(app).get("/api/integrations/intervals/events/not-an-id")
      .set("X-Test-User", "owner").expect(400);
    await request(app).get("/api/integrations/intervals/events?from=2026-02-31&to=2026-03-01")
      .set("X-Test-User", "owner").expect(400);
    await request(app).get("/api/integrations/intervals/activities?from=2026-01-01&to=2026-01-02&url=https://attacker.example")
      .set("X-Test-User", "owner").expect(400);
    await request(app).post("/api/integrations/intervals/events")
      .set("X-Test-User", "owner").send({
        uid: "workout-1", date: "2026-01-01", name: "Bad",
        zwo_xml: "<workout/>", athleteId: "other-user",
      }).expect(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("returns only sanitized JSON for allowed Intervals proxy routes", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    fetchImpl.mockImplementation(async (url) => ({
      ok: true,
      status: 200,
      json: async () => url.endsWith("/sport-settings/Ride")
        ? { id: 5, ftp: 250, power_zones: [50, 75], api_key: "secret-api-key" }
        : { id: "athlete-1", weight: null, icu_weight: 75, api_key: "secret-api-key" },
    }));
    const response = await request(app).get("/api/integrations/intervals/profile")
      .set("X-Test-User", "owner").expect(200);
    expect(response.body).toEqual({ profile: { id: 5, ftp: 250, weight: 75, power_zones: [50, 75] } });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://intervals.icu/api/v1/athlete/athlete-1");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://intervals.icu/api/v1/athlete/athlete-1/sport-settings/Ride");
    expect(JSON.stringify(response.body)).not.toContain("secret-api-key");
  });

  test("updates the Ride sport setting and does not write when its lookup fails", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    fetchImpl.mockImplementation(async (_url, options) => ({
      ok: true, status: 200, json: async () => options.method === "GET" ? { id: 42, ftp: 250 } : {},
    }));
    await request(app).put("/api/integrations/intervals/profile/ftp")
      .set("X-Test-User", "owner").send({ ftp: 260 }).expect(200);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "https://intervals.icu/api/v1/athlete/athlete-1/sport-settings/Ride",
      "https://intervals.icu/api/v1/athlete/athlete-1/sport-settings/42",
    ]);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ ftp: 260 });
    fetchImpl.mockClear();
    fetchImpl.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: "bad/id" }) });
    await request(app).put("/api/integrations/intervals/profile/ftp")
      .set("X-Test-User", "owner").send({ ftp: 260 }).expect(502);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("returns an error when the athlete or sport setting cannot be read", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key" }).expect(200);
    fetchImpl.mockImplementation(async (url) => url.endsWith("/sport-settings/Ride")
      ? { ok: false, status: 401 }
      : { ok: true, status: 200, json: async () => ({ weight: 75 }) });
    await request(app).get("/api/integrations/intervals/profile")
      .set("X-Test-User", "owner").expect(502)
      .expect(({ body }) => expect(body.error).toBe("Intervals.icu request failed"));
    fetchImpl.mockImplementation(async (url) => ({
      ok: true, status: 200, json: async () => url.endsWith("/sport-settings/Ride")
        ? { id: 5 } : { weight: 75 },
    }));
    await request(app).get("/api/integrations/intervals/profile")
      .set("X-Test-User", "owner").expect(502)
      .expect(({ body }) => expect(body.error).toBe("Intervals.icu returned an invalid response"));
  });

  test("implements each contract proxy route against the fixed Intervals.icu host", async () => {
    await request(app).put("/api/integrations/intervals").set("X-Test-User", "owner")
      .send({ athleteId: "athlete-1", apiKey: "secret-api-key", workoutType: "WORKOUT" }).expect(200);
    fetchImpl.mockImplementation(async (url, options) => {
      const path = new URL(url).pathname;
      const payload = (options.method === "PUT") ? {} :
        path.endsWith("/sport-settings/Ride") ? { id: 5, ftp: 250 } :
        path.endsWith("/events/42") && options.method === "DELETE" ? {} :
          path.endsWith("/events/42") ? { id: 42, name: "Event" } :
            path.endsWith("/activity/900/laps") ? [{ lap: 1 }] :
              path.endsWith("/activity/900/streams") ? [{ type: "watts", data: [200, null] }] :
                path.endsWith("/activity/900") ? { id: 900, name: "Ride" } :
                  path.endsWith("/wellness") ? [{ id: "2026-12-24", ctl: 60, atl: 55 }] :
                    path.endsWith("/activities") || path.endsWith("/events") ? [] :
                      { id: "athlete-1", ftp: 250, weight: 75 };
      return { ok: true, status: 200, json: async () => payload };
    });

    const calls = [
      [() => request(app).get("/api/integrations/intervals/profile").set("X-Test-User", "owner"), { profile: { id: 5, ftp: 250, weight: 75 } }],
      [() => request(app).get("/api/integrations/intervals/events?from=2026-12-01&to=2026-12-31").set("X-Test-User", "owner"), { items: [] }],
      [() => request(app).get("/api/integrations/intervals/events/42").set("X-Test-User", "owner"), { event: { id: 42, name: "Event" } }],
      [() => request(app).delete("/api/integrations/intervals/events/42").set("X-Test-User", "owner"), { deleted: true }],
      [() => request(app).get("/api/integrations/intervals/activities?from=2026-12-01&to=2026-12-31&type=Ride").set("X-Test-User", "owner"), { items: [] }],
      [() => request(app).get("/api/integrations/intervals/activities/900").set("X-Test-User", "owner"), { activity: { id: 900, name: "Ride" } }],
      [() => request(app).get("/api/integrations/intervals/activities/900/laps").set("X-Test-User", "owner"), { items: [{ lap: 1 }] }],
      [() => request(app).get("/api/integrations/intervals/activities/900/streams?types=watts&stride=2").set("X-Test-User", "owner"), { items: [{ type: "watts", data: [200, null] }] }],
      [() => request(app).get("/api/integrations/intervals/training-load?from=2026-12-01&to=2026-12-31").set("X-Test-User", "owner"), { items: [{ id: "2026-12-24", ctl: 60, atl: 55 }] }],
      [() => request(app).put("/api/integrations/intervals/profile/ftp").set("X-Test-User", "owner").send({ ftp: 260 }), { updated: true }],
    ];

    for (const [send, expected] of calls) {
      const response = await send().expect(200);
      expect(response.body).toEqual(expected);
      expect(JSON.stringify(response.body)).not.toContain("secret-api-key");
    }
    expect(fetchImpl).toHaveBeenCalledTimes(calls.length + 2);
    for (const [url, options] of fetchImpl.mock.calls) {
      expect(url).toMatch(/^https:\/\/intervals\.icu\/api\/v1\//);
      expect(options.redirect).toBe("error");
      expect(options.headers.Authorization).toBe(
        `Basic ${Buffer.from("API_KEY:secret-api-key").toString("base64")}`,
      );
    }
  });
});

const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { mkdtempSync, unlinkSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

describe("API security regression tests", () => {
  let app;
  let db;

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    await promisify(db.exec.bind(db))(`
      CREATE TABLE actuals (
        id INTEGER PRIMARY KEY, date TEXT NOT NULL, data TEXT NOT NULL,
        user_id TEXT NOT NULL, CHECK (date <> 'invalid-fixture')
      );
      INSERT INTO actuals (date, data, user_id) VALUES
        ('2025-01-01', '{"date":"2025-01-01","marker":"original"}', 'owner'),
        ('2025-01-01', '{"date":"2025-01-01","marker":"original"}', 'former-owner');
      CREATE TABLE session_v2_days (
        user_id TEXT NOT NULL, kind TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL,
        revision INTEGER NOT NULL, PRIMARY KEY (user_id, kind, date)
      );
      INSERT INTO session_v2_days VALUES
        ('startup-owner', 'actual', '2026-03-01', '{"version":"DAILY_ACTUALS v2","date":"2026-03-01","sessions":[]}', 1);
    `);

    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => {
        const userId = req.get("X-Test-User");
        return userId ? { userId } : (res.sendStatus(401), null);
      },
    }));
    jest.doMock("../services/openaiClient", () => ({}));
    jest.doMock("../services/rateLimiter", () => {
      const createRateLimiter = jest.requireActual("../services/rateLimiter");
      return (options) => createRateLimiter({ ...options, limit: 1000 });
    });
    jest.doMock("../routes/dailyPlanRoutes", () => () => express.Router());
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

  test("installs v2 write guards before the first legacy request", async () => {
    await request(app).get("/api/session-policy").set("X-Test-User", "startup-owner").expect(200);
    const run = promisify(db.run.bind(db));
    await expect(run("INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
      ["startup-owner", "2026-03-01", "{}"])).rejects.toThrow("SESSION_V2_UPGRADE_REQUIRED");
    await run("UPDATE session_v2_legacy_write_gate SET blocked = 1 WHERE id = 1");
    try {
      await expect(run("INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
        ["startup-owner", "2026-03-02", "{}"])).rejects.toThrow("SESSION_V2_LEGACY_WRITES_BLOCKED");
    } finally {
      await run("UPDATE session_v2_legacy_write_gate SET blocked = 0 WHERE id = 1");
    }
  });

  test("rejects new legacy actuals on or after the configured cutover", async () => {
    const oldFlag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    const oldCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = "true";
    process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2026-07-01";
    try {
      await request(app).get("/api/session-policy").set("X-Test-User", "cutover-owner")
        .expect(200, { cutover_date: "2026-07-01", default_format: "v1" });
      await request(app).post("/api/actuals").set("X-Test-User", "cutover-owner")
        .send({ date: "2026-07-01" }).expect(409)
        .expect(({ body }) => expect(body.code).toBe("SESSION_V2_REQUIRED"));
      await request(app).patch("/api/actuals/by-date/2026-07-02").set("X-Test-User", "cutover-owner")
        .set("If-Match", '"0"').send({ changes: {} }).expect(409)
        .expect(({ body }) => expect(body.code).toBe("SESSION_V2_REQUIRED"));
      await request(app).post("/api/actuals/import").set("X-Test-User", "cutover-owner")
        .send({ mode: "merge", items: [{ date: "2026-07-03" }], preview: true }).expect(409)
        .expect(({ body }) => expect(body.code).toBe("SESSION_V2_REQUIRED"));
      await request(app).post("/api/actuals/import").set("X-Test-User", "cutover-owner")
        .send({ mode: "merge", items: [{ date: "not-a-date" }], preview: true }).expect(400);
      await request(app).post("/api/actuals").set("X-Test-User", "cutover-owner")
        .send({ date: "2026-06-30" }).expect(201);
    } finally {
      if (oldFlag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
      else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = oldFlag;
      if (oldCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
      else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = oldCutover;
    }
  });

  test("keeps existing post-cutover legacy actuals readable but rejects every write path", async () => {
    const oldCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    const user = "existing-cutover-owner";
    const day = { date: "2026-07-02", gym: { done: true, sets: [{ exercise: "Squat", reps: 8, load: 60 }] } };
    try {
      const saved = await request(app).post("/api/actuals").set("X-Test-User", user).send(day).expect(201);
      const id = saved.body.id;
      const match = `"${saved.body.revision}"`;
      process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2026-07-01";
      const blocked = (response) => expect(response.body.code).toBe("SESSION_V2_REQUIRED");
      await request(app).patch(`/api/actuals/by-date/${day.date}`).set("X-Test-User", user)
        .set("If-Match", match).send({ changes: { sleep_h: 8 } }).expect(409).expect(blocked);
      await request(app).patch(`/api/actuals/${id}/sets`).set("X-Test-User", user)
        .set("If-Match", match).send({ operations: [{ op: "update", index: 0, changes: { reps: 9 } }] })
        .expect(409).expect(blocked);
      await request(app).put(`/api/actuals/${id}`).set("X-Test-User", user)
        .set("If-Match", match).send({ ...day, sleep_h: 8 }).expect(409).expect(blocked);
      await request(app).delete(`/api/actuals/${id}`).set("X-Test-User", user)
        .set("If-Match", match).expect(409).expect(blocked);
      for (const input of [
        { mode: "merge", items: [day] },
        { mode: "replace", items: [{ date: "2026-06-30" }] },
      ]) {
        const preview = await request(app).post("/api/actuals/import").set("X-Test-User", user)
          .send({ ...input, preview: true }).expect(200);
        await request(app).post("/api/actuals/import").set("X-Test-User", user)
          .send({ ...input, expected: preview.body.expected }).expect(409).expect(blocked);
      }
      await request(app).get(`/api/actuals/${id}`).set("X-Test-User", user).expect(200)
        .expect(({ body }) => expect(body.item.data).toMatchObject(day));
    } finally {
      if (oldCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
      else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = oldCutover;
    }
  });

  test("imports a backup from a former account into the signed-in account", async () => {
    const body = {
      mode: "merge",
      items: [{
        user_id: "former-owner",
        data: { date: "2025-01-01", marker: "restored", userId: "former-owner" },
      }],
    };
    const preview = await request(app).post("/api/actuals/import").set("X-Test-User", "owner")
      .send({ ...body, preview: true }).expect(200);
    const imported = await request(app)
      .post("/api/actuals/import").set("X-Test-User", "owner")
      .send({ ...body, expected: preview.body.expected }).expect(200);
    expect(imported.body).toMatchObject({ inserted: 0, updated: 1 });

    const own = await request(app).get("/api/actuals").set("X-Test-User", "owner").expect(200);
    expect(own.body.items[0].data).toEqual({ date: "2025-01-01", marker: "restored" });
    const former = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(former.body.items[0].data.marker).toBe("original");
  });

  test("keeps existing data when a replace import fails after deleting the old rows", async () => {
    const body = {
      mode: "replace",
      items: [{ date: "2025-02-01" }, { date: "invalid-fixture" }],
    };
    const preview = await request(app).post("/api/actuals/import").set("X-Test-User", "former-owner")
      .send({ ...body, preview: true }).expect(200);
    await request(app).post("/api/actuals/import").set("X-Test-User", "former-owner")
      .send({ ...body, expected: preview.body.expected }).expect(500);

    const list = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(list.body.items.map((row) => row.date)).toEqual(["2025-01-01"]);
  });

  test.each(["merge", "replace"])("rejects a stale %s import preview without changing data", async (mode) => {
    const user = `import-race-${mode}`;
    const date = "2026-03-16";
    const created = await request(app).post("/api/actuals").set("X-Test-User", user).send({ date, notes: "original" }).expect(201);
    const body = { mode, items: [{ date, notes: "backup" }] };
    await request(app).post("/api/actuals/import").set("X-Test-User", user).send(body).expect(428);
    const preview = await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ ...body, preview: true }).expect(200);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${created.body.revision}"`)
      .send({ changes: { sleep_h: 8 } }).expect(200);
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ ...body, expected: preview.body.expected }).expect(409);
    const stored = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200);
    expect(stored.body.items[0].data).toEqual({ date, notes: "original", sleep_h: 8 });
  });

  test.each(["merge", "replace"])("rejects a %s import if a day appeared after preview", async (mode) => {
    const user = `import-new-${mode}`;
    const date = "2026-03-17";
    const body = { mode, items: [{ date, notes: "backup" }] };
    const preview = await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ ...body, preview: true }).expect(200);
    expect(preview.body.expected).toEqual([]);
    await request(app).post("/api/actuals").set("X-Test-User", user).send({ date, notes: "new" }).expect(201);
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ ...body, expected: preview.body.expected }).expect(409);
    const stored = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200);
    expect(stored.body.items[0].data.notes).toBe("new");
  });

  test("rejects malformed or duplicate backup entries instead of importing a subset", async () => {
    const user = "invalid-import";
    await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date: "2026-03-19", notes: "preserve" }).expect(201);
    for (const items of [
      [{ date: "2026-03-18" }, { notes: "missing date" }],
      [{ date: "2026-03-18" }, { date: "2026-03-18" }],
    ]) {
      await request(app).post("/api/actuals/import").set("X-Test-User", user)
        .send({ mode: "replace", items, expected: [] }).expect(400);
    }
    const stored = await request(app).get("/api/actuals").set("X-Test-User", user).expect(200);
    expect(stored.body.items.map((row) => row.data.notes)).toEqual(["preserve"]);
  });

  test("authenticates before parsing JSON and enforces the route body limit", async () => {
    const oversized = { message: "x".repeat(33 * 1024) };
    await request(app).post("/api/nutrition/estimate").send(oversized).expect(401);
    await request(app).post("/api/nutrition/estimate").set("X-Test-User", "owner").send(oversized).expect(413);
  });

  test("does not serve legacy static upload URLs", async () => {
    await request(app).get("/api/uploads/photos/owner/2025-01-01/front.png").expect(404);
  });

  test("requires authentication for session capabilities", async () => {
    await request(app).get("/api/v2/sessions/capabilities").expect(401);
  });

  test("filters actuals before pagination and isolates single-entry reads", async () => {
    const add = async (date, user) => (await request(app).post("/api/actuals")
      .set("X-Test-User", user).send({ date, gym: { sets: [{ reps: 5, load: 10 }] } }).expect(201)).body.id;
    const first = await add("2025-03-01", "filter-owner");
    const second = await add("2025-03-02", "filter-owner");
    await add("2025-03-02", "other-owner");
    await add("2025-03-03", "filter-owner");
    await request(app).get(`/api/actuals/${first}`).expect(401);
    await request(app).get(`/api/actuals/${first}`).set("X-Test-User", "other-owner").expect(404);
    const single = await request(app).get(`/api/actuals/${first}`).set("X-Test-User", "filter-owner").expect(200);
    expect(single.body.item.data.gym.volume_kg).toBe(50);
    const list = await request(app).get("/api/actuals?from=2025-03-01&to=2025-03-02&limit=1")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(list.body.items[0].id).toBe(second);
    expect(list.body.pagination).toMatchObject({ total: 2, nextOffset: 1, hasMore: true });
    const page = await request(app).get("/api/actuals?from=2025-03-01&to=2025-03-02&limit=1&offset=1")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(page.body.items[0]).toEqual(single.body.item);
    await request(app).get("/api/actuals?from=2025-02-30").set("X-Test-User", "filter-owner").expect(400);
    await request(app).get("/api/actuals?from=2025-03-02&to=2025-03-01").set("X-Test-User", "filter-owner").expect(400);
    const fromOnly = await request(app).get("/api/actuals?from=2025-03-03")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(fromOnly.body.pagination.total).toBe(1);
    const toOnly = await request(app).get("/api/actuals?to=2025-03-01")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(toOnly.body.pagination.total).toBe(1);
    expect(toOnly.body.items[0].id).toBe(first);
  });

  test("legacy actuals and aggregates reject v2 dates without affecting other users or ranges", async () => {
    const { run } = require("../services/dailyPlanStore");
    const v2 = require("../services/sessionV2Store");
    await v2.initialize(db);
    const user = "v2-guard-owner", date = "2026-03-10";
    await v2.save(db, user, "actual", { version: "DAILY_ACTUALS v2", date, sessions: [] }, 0);
    const list = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(409);
    expect(list.body.code).toBe("SESSION_V2_UPGRADE_REQUIRED");
    await request(app).get("/api/actuals?to=2026-03-09").set("X-Test-User", user).expect(200);
    await request(app).get(`/api/actuals?from=${date}`).set("X-Test-User", "other-owner").expect(200);
    await request(app).get(`/api/weight/series?end=${date}&days=7`).set("X-Test-User", user).expect(409);
    await request(app).get(`/api/nutrition/summary?date=${date}`).set("X-Test-User", user).expect(409);
    await request(app).post("/api/actuals").set("X-Test-User", user).send({ date, sleep_h: 8 }).expect(409);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", '"0"')
      .send({ changes: { sleep_h: 8 } }).expect(409);
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ mode: "replace", items: [{ date: "2026-03-09" }] }).expect(409);
  });

  test("rejects versioned actuals through legacy create, replace, patch and import paths", async () => {
    const user = "legacy-format-guard";
    const date = "2026-03-12";
    const v2 = { version: "DAILY_ACTUALS v2", date, sessions: [
      { session_id: "ride", sport: "cycling", sets: [] },
    ] };
    const create = (body) => request(app).post("/api/actuals").set("X-Test-User", user).send(body);
    await create(v2).expect(409);
    await create({ ...v2, version: "DAY_PLAN v2" }).expect(409);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", '"0"')
      .send({ changes: { version: v2.version, sessions: v2.sessions } }).expect(409);
    const legacy = { date, notes: "preserve" };
    const saved = await create(legacy).expect(201);
    await request(app).put(`/api/actuals/${saved.body.id}`).set("X-Test-User", user)
      .send(v2).expect(409);
    for (const mode of ["merge", "replace"]) {
      await request(app).post("/api/actuals/import").set("X-Test-User", user)
        .send({ mode, items: [{ date: "2026-03-11", notes: "must not be inserted" }, v2] }).expect(409);
    }
    const rows = await promisify(db.all.bind(db))("SELECT date, data FROM actuals WHERE user_id = ?", [user]);
    expect(rows).toEqual([{ date, data: JSON.stringify(legacy) }]);
  });

  test("protects a versioned actual already stored in the legacy table", async () => {
    const user = "misfiled-v2";
    const date = "2026-03-14";
    const v2 = { version: "DAILY_ACTUALS v2", date, sessions: [
      { session_id: "strength", sport: "strength", sets: [{ set_id: "s1", recorded_name: "Presse" }] },
    ] };
    await promisify(db.run.bind(db))(
      "INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)", [user, date, JSON.stringify(v2)]);
    const row = await promisify(db.get.bind(db))("SELECT id, date, data, mutation_revision FROM actuals WHERE user_id = ? AND date = ?", [user, date]);
    const revision = require("../services/actuals").version(row);
    await request(app).get(`/api/actuals?from=${date}&to=${date}`).set("X-Test-User", user).expect(409);
    await request(app).get(`/api/actuals/${row.id}`).set("X-Test-User", user).expect(409);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${revision}"`)
      .send({ changes: { notes: "changed" } }).expect(409);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user).set("If-Match", `"${revision}"`)
      .send({ date, notes: "replaced" }).expect(409);
    await request(app).delete(`/api/actuals/${row.id}`).set("X-Test-User", user).set("If-Match", `"${revision}"`).expect(409);
    for (const mode of ["merge", "replace"]) {
      await request(app).post("/api/actuals/import").set("X-Test-User", user)
        .send({ mode, items: [{ date, notes: "replaced" }] }).expect(409);
    }
    const stored = await promisify(db.get.bind(db))("SELECT data FROM actuals WHERE id = ?", [row.id]);
    expect(JSON.parse(stored.data)).toEqual(v2);
    await request(app).get(`/api/actuals?from=${date}&to=${date}`).set("X-Test-User", "other-owner").expect(200);
  });

  test.each(["put", "delete"])("does not %s a legacy row changed to v2 after it was read", async (method) => {
    const user = `legacy-race-${method}`;
    const date = "2026-03-15";
    const saved = await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date, notes: "original" }).expect(201);
    const v2 = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    await promisify(db.run.bind(db))("UPDATE actuals SET data = ? WHERE id = ?", [JSON.stringify(v2), saved.body.id]);
    const requestForRow = request(app)[method](`/api/actuals/${saved.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${saved.body.revision}"`);
    await (method === "put" ? requestForRow.send({ date, notes: "replacement" }) : requestForRow).expect(409);
    const row = await promisify(db.get.bind(db))("SELECT data FROM actuals WHERE id = ?", [saved.body.id]);
    expect(JSON.parse(row.data)).toEqual(v2);
  });

  test("round-trips a user-owned exercise identity in recorded actuals", async () => {
    const user = "exercise-owner";
    const exercise = (await request(app).post("/api/exercises/personal")
      .set("X-Test-User", user).send({ name: "Meine Beinpresse", exercise_id: "leg-press" }).expect(201)).body.exercise;
    const set = { exercise: exercise.name, personal_exercise_id: exercise.id,
      exercise_id: exercise.exercise_id, reps: 8, load: 100 };
    const created = (await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date: "2026-03-09", gym: { sets: [set] } }).expect(201)).body;
    const saved = await request(app).get(`/api/actuals/${created.id}`).set("X-Test-User", user).expect(200);
    expect(saved.body.item.data.gym.sets[0]).toMatchObject(set);
    await request(app).get(`/api/actuals/${created.id}`).set("X-Test-User", "other-owner").expect(404);
  });

  test("prevents duplicate creates and stale replacements without affecting another user", async () => {
    const date = "2026-03-10";
    const create = (user) => request(app).post("/api/actuals")
      .set("X-Test-User", user).send({ date, sleep_h: 8 });
    const [first, second] = await Promise.all([create("race-owner"), create("race-owner")]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const created = first.status === 201 ? first.body : second.body;
    await create("race-other").expect(201);
    const saved = await request(app).get(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").expect(200);
    expect(saved.body.item.revision).toBe(created.revision);
    await request(app).put(`/api/actuals/${created.id}`).set("X-Test-User", "race-owner")
      .send({ date, sleep_h: 7 }).expect(428);
    await request(app).delete(`/api/actuals/${created.id}`).set("X-Test-User", "race-owner").expect(428);
    const updated = await request(app).put(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").set("If-Match", `"${created.revision}"`)
      .send({ date, sleep_h: 7 }).expect(200);
    expect(updated.body.revision).not.toBe(created.revision);
    await request(app).put(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").set("If-Match", `"${created.revision}"`)
      .send({ date, sleep_h: 6 }).expect(409);
    await request(app).delete(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").set("If-Match", `"${created.revision}"`).expect(409);
    await request(app).put(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-other").set("If-Match", `"${updated.body.revision}"`)
      .send({ date, sleep_h: 6 }).expect(404);
    const parallel = await Promise.all([6, 9].map((sleep_h) =>
      request(app).put(`/api/actuals/${created.id}`).set("X-Test-User", "race-owner")
        .set("If-Match", `"${updated.body.revision}"`).send({ date, sleep_h })));
    expect(parallel.map((response) => response.status).sort()).toEqual([200, 409]);
    const latest = await request(app).get(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").expect(200);
    expect([6, 9]).toContain(latest.body.item.data.sleep_h);
    await request(app).delete(`/api/actuals/${created.id}`)
      .set("X-Test-User", "race-owner").set("If-Match", `"${latest.body.item.revision}"`).expect(200);
  });

  test("rejects concurrent stale partial updates and supports reviewed retries", async () => {
    const date = "2026-04-10";
    const patch = (changes, append = false, revision = "0") => request(app)
      .patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "patch-owner")
      .set("If-Match", `"${revision}"`)
      .send({ changes, append });
    const results = await Promise.all([
      patch({ sleep_h: 8 }),
      patch({ ride: { RPE: 5 } }),
      patch({ gym: { sets: [{ exercise: "Squat", reps: 8 }] } }, true),
      patch({ gym: { sets: [{ exercise: "Row", reps: 6 }] } }, true),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409, 409, 409]);
    let revision = results.find((result) => result.status === 200).body.revision;
    for (const [changes, append] of [
      [{ sleep_h: 8 }, false], [{ ride: { RPE: 5 } }, false],
    ]) revision = (await patch(changes, append, revision).expect(200)).body.revision;
    const response = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", "patch-owner").expect(200);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].data).toMatchObject({ date, sleep_h: 8, ride: { RPE: 5 } });
    expect(response.body.items[0].revision).toBe(revision);
  });

  test("rejects malformed new sets and keeps historical malformed sets readable", async () => {
    const user = "invalid-set-owner", date = "2026-04-11";
    for (const invalid of [null, {}, 1, "sets"]) {
      await request(app).post("/api/actuals").set("X-Test-User", user)
        .send({ date, gym: { sets: invalid } }).expect(400);
    }
    for (const [index, gym] of [{}, { sets: [] }, { sets: [{ reps: 8 }] }].entries()) {
      await request(app).post("/api/actuals").set("X-Test-User", `${user}-${index}`)
        .send({ date, gym }).expect(201);
    }
    for (const invalid of [null, [], 1, "set"]) {
      await request(app).post("/api/actuals").set("X-Test-User", user)
        .send({ date, gym: { sets: [invalid] } }).expect(400);
      await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
        .set("If-Match", '"0"').send({ changes: { gym: { sets: [invalid] } }, append: true }).expect(400);
    }
    const saved = await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .set("If-Match", '"0"').send({ changes: { gym: { sets: [{ reps: 8, load: 10 }] } }, append: true }).expect(200);
    await request(app).get(`/api/actuals/${saved.body.id}`).set("X-Test-User", user).expect(200)
      .expect(({ body }) => expect(body.item.data.gym.volume_kg).toBe(80));
    const run = promisify(db.run.bind(db));
    await run("UPDATE actuals SET data = ? WHERE id = ?", [JSON.stringify({ date, gym: { sets: [null] } }), saved.body.id]);
    const warning = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await request(app).get(`/api/actuals/${saved.body.id}`).set("X-Test-User", user).expect(200)
        .expect(({ body }) => expect(body.item.data.gym).toEqual({ sets: [null], volume_kg: null }));
      expect(warning).toHaveBeenCalledWith("Ungueltige Gym-Saetze, actuals.id:", saved.body.id);
    } finally {
      warning.mockRestore();
    }
  });

  test("preserves ambiguous legacy records and allows explicit ID edits", async () => {
    const date = "2026-05-10";
    const run = promisify(db.run.bind(db));
    await run("INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?), (?, ?, ?)",
      ["legacy-duplicates", date, JSON.stringify({ date, notes: "first" }),
        "legacy-duplicates", date, JSON.stringify({ date, notes: "second" })]);
    const list = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", "legacy-duplicates").expect(200);
    expect(list.body.items).toHaveLength(2);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "legacy-duplicates").set("If-Match", '"0"')
      .send({ changes: { sleep_h: 8 } }).expect(409);
    await request(app).post("/api/actuals/import").set("X-Test-User", "legacy-duplicates")
      .send({ mode: "merge", items: [{ date, notes: "imported" }] }).expect(409);
    const item = list.body.items[1];
    await request(app).put(`/api/actuals/${item.id}`).set("X-Test-User", "legacy-duplicates")
      .set("If-Match", `"${item.revision}"`).send({ date, notes: "edited" }).expect(200);
    const after = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", "legacy-duplicates").expect(200);
    expect(after.body.items.map((row) => row.data.notes)).toEqual(["first", "edited"]);
  });

  test("does not move an entry onto another existing date", async () => {
    const user = "date-move";
    const first = await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date: "2026-05-01", notes: "first" }).expect(201);
    await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date: "2026-05-02", notes: "second" }).expect(201);
    await request(app).put(`/api/actuals/${first.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${first.body.revision}"`).send({ date: "2026-05-02", notes: "first" }).expect(409);
    const list = await request(app).get("/api/actuals").set("X-Test-User", user).expect(200);
    expect(list.body.items.map((row) => row.data.notes)).toEqual(["second", "first"]);
  });

  test("does not overwrite malformed legacy records or incompatible gym fields", async () => {
    const date = "2026-06-10";
    await promisify(db.run.bind(db))("INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
      ["malformed-owner", date, "{broken"]);
    const entry = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", "malformed-owner").expect(200);
    expect(entry.body.items[0].revision).toBeNull();
    const raw = await promisify(db.get.bind(db))("SELECT id, date, data, mutation_revision FROM actuals WHERE id = ?", [entry.body.items[0].id]);
    const malformedRevision = require("../services/actuals").version(raw);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "malformed-owner").set("If-Match", `"${malformedRevision}"`)
      .send({ changes: { sleep_h: 8 } }).expect(409);
    await request(app).put(`/api/actuals/${entry.body.items[0].id}`).set("X-Test-User", "malformed-owner")
      .set("If-Match", `"${malformedRevision}"`).send({ date, sleep_h: 8 }).expect(409);
    const malformed = await promisify(db.get.bind(db))(
      "SELECT data FROM actuals WHERE id = ?", [entry.body.items[0].id]);
    expect(malformed.data).toBe("{broken");
    const created = await request(app).post("/api/actuals").set("X-Test-User", "legacy-gym")
      .send({ date, gym: "legacy text" }).expect(201);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "legacy-gym").set("If-Match", `"${created.body.revision}"`)
      .send({ changes: { gym: { sets: [{ exercise: "Row" }] } }, append: true }).expect(409);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", "legacy-gym")
      .set("If-Match", `"${created.body.revision}"`).send({ date, gym: { sets: [] } }).expect(409);
    const stored = await request(app).get(`/api/actuals/${created.body.id}`)
      .set("X-Test-User", "legacy-gym").expect(200);
    expect(stored.body.item.data.gym).toBe("legacy text");
  });

  test("preserves untouched legacy fields on a partial update", async () => {
    const date = "2026-06-11";
    const original = { date, gym: { sets: [], volume_kg: 321, legacy: "keep" }, custom: { flag: true } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", "partial-owner")
      .send(original).expect(201);
    const partial = await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "partial-owner")
      .set("If-Match", `"${created.body.revision}"`).send({ changes: { sleep_h: 8 } }).expect(200);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "partial-owner").set("If-Match", `"${partial.body.revision}"`)
      .send({ changes: { gym: { volume_kg: 10 } } }).expect(400);
    const row = await promisify(db.get.bind(db))("SELECT data FROM actuals WHERE id = ?", [created.body.id]);
    expect(JSON.parse(row.data)).toEqual({ ...original, sleep_h: 8 });
  });

  test("preserves gym sets when partially updating the strength session RPE", async () => {
    const user = "gym-rpe-owner";
    const date = "2026-06-11";
    const gym = { done: true, session_type: "strength", sets: [{ exercise: "Squat", reps: 8, load: 60 }] };
    const created = await request(app).post("/api/actuals").set("X-Test-User", user)
      .send({ date, gym }).expect(201);
    const saved = await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ changes: { gym: { RPE: 5.5 } } }).expect(200);
    expect(saved.body.after).toEqual({ gym: { RPE: 5.5 } });
    const readback = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(readback.body.item.data.gym).toMatchObject({ ...gym, RPE: 5.5 });
    for (const RPE of [-1, 10.1]) {
      await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
        .set("If-Match", `"${saved.body.revision}"`).send({ changes: { gym: { RPE } } }).expect(400);
    }
  });

  test("does not silently drop unknown legacy fields during replacement", async () => {
    const user = "retained-legacy";
    const original = { date: "2026-06-12", custom: { nested: { note: "keep", value: 3 } } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", user).send(original).expect(201);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ ...original, custom: { nested: { value: 3 } } }).expect(409);
    const stored = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(stored.body.item.data).toEqual(original);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`)
      .send({ ...original, custom: { nested: { note: null, value: 3 } } }).expect(200);
  });

  test("applies explicit set operations against a revision without losing unknown fields", async () => {
    const user = "targeted-sets";
    const day = { date: "2026-06-13", gym: { sets: [
      { exercise: "Row", reps: 8, notes: "keep", custom: { sensor: "original" } },
      { exercise: "Row", reps: 6, notes: "second" },
    ] } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", user).send(day).expect(201);
    const url = `/api/actuals/${created.body.id}/sets`;
    const operations = [{ op: "update", index: 0, changes: { reps: 9 } },
      { op: "insert", index: 1, set: { exercise: "Squat", reps: 5 } }];
    await request(app).patch(url).set("X-Test-User", user).send({ operations }).expect(428);
    await request(app).patch(url).set("X-Test-User", "other-owner")
      .set("If-Match", `"${created.body.revision}"`).send({ operations }).expect(404);
    const saved = await request(app).patch(url).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ operations }).expect(200);
    expect(saved.body.data.gym.sets).toEqual([
      { exercise: "Row", reps: 9, notes: "keep", custom: { sensor: "original" } },
      { exercise: "Squat", reps: 5 },
      { exercise: "Row", reps: 6, notes: "second" },
    ]);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${saved.body.revision}"`).send({ ...day, gym: { sets: [] } }).expect(409);
    await request(app).patch(`/api/actuals/by-date/${day.date}`).set("X-Test-User", user).set("If-Match", `"${saved.body.revision}"`)
      .send({ changes: { gym: { sets: [] } } }).expect(409);
    await request(app).patch(url).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ operations }).expect(409);
    await request(app).patch(url).set("X-Test-User", user)
      .set("If-Match", `"${saved.body.revision}"`).send({ operations: [
        { op: "update", index: 0, changes: { reps: 10 } }, { op: "remove", index: 9 },
      ] }).expect(409);
    const stored = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(stored.body.item.data.gym.sets).toEqual(saved.body.data.gym.sets);
  });

  test("rejects stale operations after a legacy write changes and restores the same bytes", async () => {
    const user = "aba-owner";
    const day = { date: "2026-06-14", gym: { sets: [{ exercise: "Row", reps: 8 }] } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", user).send(day).expect(201);
    const preview = await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [day], preview: true }).expect(200);
    const update = promisify(db.run.bind(db));
    await update("UPDATE actuals SET data = ? WHERE id = ?", [JSON.stringify({ ...day, notes: "changed" }), created.body.id]);
    await update("UPDATE actuals SET data = ? WHERE id = ?", [JSON.stringify(day), created.body.id]);
    const current = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(current.body.item.revision).not.toBe(created.body.revision);
    const operations = [{ op: "update", index: 0, changes: { reps: 9 } }];
    await request(app).patch(`/api/actuals/${created.body.id}/sets`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ operations }).expect(409);
    await request(app).patch(`/api/actuals/by-date/${day.date}`).set("X-Test-User", user)
      .send({ changes: { sleep_h: 8 } }).expect(428);
    await request(app).patch(`/api/actuals/by-date/${day.date}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ changes: { sleep_h: 8 } }).expect(409);
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [day], expected: preview.body.expected }).expect(409);
    const latest = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(latest.body.item.data.gym.sets).toEqual(day.gym.sets);
  });

  test("rejects implicit loss of nested arrays and objects in replacements and partial updates", async () => {
    const user = "arrays-owner";
    const day = { date: "2026-06-15", custom: { tags: [{ vendor: "keep" }], info: { detail: "keep" } } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", user).send(day).expect(201);
    for (const custom of [{ tags: [] }, { info: "replace" }]) {
      await request(app).patch(`/api/actuals/by-date/${day.date}`).set("X-Test-User", user)
        .set("If-Match", `"${created.body.revision}"`).send({ changes: { custom } }).expect(409);
    }
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ ...day, custom: { tags: [], info: day.custom.info } }).expect(409);
    const saved = await request(app).get(`/api/actuals/${created.body.id}`).set("X-Test-User", user).expect(200);
    expect(saved.body.item.data).toEqual(day);
  });

  test("validates new actual values while keeping incomplete records and zero placeholders", async () => {
    const user = "validation-owner";
    const date = "2026-08-01";
    const create = (data) => request(app).post("/api/actuals").set("X-Test-User", user).send(data);
    await create({ date: "2026-02-30" }).expect(400);
    for (const changes of [
      { sleep_h: -1 }, { sleep_h: 25 }, { sleep_h: "eight" }, { morning_weight_kg: -1 },
      { gym: { sets: [{ reps: -1 }] } }, { gym: { sets: [{ load: -1 }] } },
      { ride: { RPE: 11 } }, { ride: { NP_W: -1 } },
      { nutrition: { totals_P_g: -1 } }, { body: { waist_cm: -1 } },
    ]) await create({ date, ...changes }).expect(400);
    const initial = {
      date, sleep_h: 24, gym: { sets: [{ exercise: "Row", reps: "", load: 0 }] },
      ride: { RPE: 10, HR_drift_pct: -3 }, nutrition: { totals_kcal: null },
    };
    const created = await create(initial).expect(201);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${created.body.revision}"`)
      .send({ changes: { gym: { sets: [{ exercise: "Squat", reps: -1 }] } }, append: true }).expect(400);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .set("If-Match", `"${created.body.revision}"`).send({ ...initial, sleep_h: 25 }).expect(400);
    const saved = await request(app).get(`/api/actuals/${created.body.id}`)
      .set("X-Test-User", user).expect(200);
    expect(saved.body.item.data.gym.sets[0]).toMatchObject({ reps: "", load: 0 });
  });

  test("restores and edits legacy values without accepting new invalid values", async () => {
    const user = "legacy-validation";
    const date = "2026-08-02";
    const data = { date, sleep_h: 30, gym: { sets: [
      { exercise: "First", reps: -2 }, { exercise: "Second", reps: 4 },
    ] } };
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ mode: "merge", items: [data], expected: [] }).expect(200);
    const row = (await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200)).body.items[0];
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${row.revision}"`)
      .send({ changes: { ride: { RPE: 5 } } }).expect(200);
    const current = (await request(app).get(`/api/actuals/${row.id}`).set("X-Test-User", user).expect(200)).body.item;
    const reordered = { ...data, ride: { RPE: 5 }, notes: "kept", gym: {
      sets: [...data.gym.sets].reverse().map(({ exercise, reps }) => ({ reps, exercise })),
    } };
    const setsUpdate = await request(app).patch(`/api/actuals/${row.id}/sets`).set("X-Test-User", user)
      .set("If-Match", `"${current.revision}"`).send({ operations: [
        { op: "remove", index: 0 }, { op: "insert", index: 1, set: data.gym.sets[0] },
      ] }).expect(200);
    const replacement = await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .set("If-Match", `"${setsUpdate.body.revision}"`).send(reordered).expect(200);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .set("If-Match", `"${replacement.body.revision}"`).send({ ...reordered, sleep_h: 31 }).expect(400);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${replacement.body.revision}"`)
      .send({ changes: { gym: { sets: [{ exercise: "Third", reps: -2 }] } }, append: true }).expect(400);
  });

  test.each(["reps", "load"])("binds legacy %s exceptions to unchanged sets", async (field) => {
    const user = `legacy-set-${field}`;
    const date = "2026-08-03";
    const sets = [{ exercise: "Row", [field]: -2 }, { exercise: "Squat", [field]: 4 }];
    const data = { date, gym: { sets } };
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [data], expected: [] }).expect(200);
    const row = (await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200)).body.items[0];
    for (const invalidSets of [
      [{ exercise: "Row", [field]: 8 }, { exercise: "Squat", [field]: -2 }],
      [{ ...sets[0], notes: "changed set" }, sets[1]],
      [sets[0], sets[0], sets[1]],
    ]) {
      await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
        .set("If-Match", `"${row.revision}"`).send({ ...data, gym: { sets: invalidSets } }).expect(400);
      await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user).set("If-Match", `"${row.revision}"`)
        .send({ changes: { gym: { sets: invalidSets } } }).expect(400);
    }
    const stored = await request(app).get(`/api/actuals/${row.id}`)
      .set("X-Test-User", user).expect(200);
    expect(stored.body.item.data).toEqual(row.data);
    const reordered = await request(app).patch(`/api/actuals/${row.id}/sets`).set("X-Test-User", user)
      .set("If-Match", `"${row.revision}"`).send({ operations: [
        { op: "remove", index: 0 }, { op: "insert", index: 1, set: sets[0] },
      ] }).expect(200);
    await request(app).patch(`/api/actuals/${row.id}/sets`).set("X-Test-User", user)
      .set("If-Match", `"${reordered.body.revision}"`)
      .send({ operations: [{ op: "update", index: 1, changes: { [field]: 8 } }] }).expect(200);
  });

  test("keeps historical dates editable by ID without admitting new invalid dates", async () => {
    const user = "legacy-date";
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [{ date: "legacy-date", notes: "old" }], expected: [] }).expect(200);
    const row = (await request(app).get("/api/actuals").set("X-Test-User", user).expect(200)).body.items[0];
    const updated = await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .set("If-Match", `"${row.revision}"`).send({ date: "legacy-date", notes: "edited" }).expect(200);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .set("If-Match", `"${updated.body.revision}"`).send({ date: "2026-02-30", notes: "edited" }).expect(400);
    await request(app).get(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .expect(200).expect(({ body }) => expect(body.item.data.notes).toBe("edited"));
  });

  test.each([
    ["get", "/dashboard"], ["get", "/plans"], ["post", "/plans/reload"],
    ["get", "/plan/selection"], ["post", "/plan/selection"],
    ["get", "/masterplan"], ["put", "/masterplan"], ["get", "/masterplan/history"],
  ])("both mounted %s routes require authentication for %s", async (method, suffix) => {
    await request(app)[method](`/api/coach${suffix}`).expect(401);
    await request(app)[method](`/api/training${suffix}`).expect(401);
  });
});

test("concurrent appends with the same revision conflict across SQLite connections", async () => {
  const { patchDay } = require("../services/actuals");
  const { initializeActualRevisions } = require("../services/actualRevisions");
  const dir = mkdtempSync(path.join(tmpdir(), "metriccore-actuals-"));
  const file = path.join(dir, "test.sqlite");
  const first = new sqlite3.Database(file);
  const second = new sqlite3.Database(file);
  first.configure("busyTimeout", 5000);
  second.configure("busyTimeout", 5000);
  try {
    await promisify(first.run.bind(first))("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    await promisify(first.exec.bind(first))(`CREATE TABLE session_installation_policy (id INTEGER PRIMARY KEY, default_format TEXT);
      INSERT INTO session_installation_policy VALUES (1, 'v1');`);
    await initializeActualRevisions(first);
    const updates = Array.from({ length: 10 }, (_, index) =>
      patchDay(index % 2 ? first : second, "synthetic", "2026-07-10",
        { gym: { sets: [{ exercise: `set-${index}` }] } }, true, "0"));
    const outcomes = await Promise.allSettled(updates);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected")
      .every((result) => result.reason.status === 409)).toBe(true);
    const rows = await promisify(first.all.bind(first))("SELECT data FROM actuals");
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].data).gym.sets).toHaveLength(1);
  } finally {
    await promisify(first.close.bind(first))();
    await promisify(second.close.bind(second))();
    unlinkSync(file);
    rmdirSync(dir);
  }
});

test("AI quota applies across requests, resets, and isolates users", () => {
  const { allowAiRequest } = require("../services/aiRequestLimit");
  const now = jest.spyOn(Date, "now").mockReturnValue(20_000_000);
  const res = {
    set: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  try {
    for (let i = 0; i < 12; i++) expect(allowAiRequest("one", res)).toBe(true);
    expect(allowAiRequest("one", res)).toBe(false);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.set).toHaveBeenCalledWith("Retry-After", "600");
    expect(allowAiRequest("two", res)).toBe(true);
    now.mockReturnValue(20_600_000);
    expect(allowAiRequest("one", res)).toBe(true);
  } finally {
    now.mockRestore();
  }
});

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
    `);

    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => {
        const userId = req.get("X-Test-User");
        return userId ? { userId } : (res.sendStatus(401), null);
      },
    }));
    jest.doMock("../services/openaiClient", () => ({}));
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

  test("imports a backup from a former account into the signed-in account", async () => {
    const imported = await request(app)
      .post("/api/actuals/import").set("X-Test-User", "owner")
      .send({
        mode: "merge",
        items: [{
          user_id: "former-owner",
          data: { date: "2025-01-01", marker: "restored", userId: "former-owner" },
        }],
      }).expect(200);
    expect(imported.body).toMatchObject({ inserted: 0, updated: 1 });

    const own = await request(app).get("/api/actuals").set("X-Test-User", "owner").expect(200);
    expect(own.body.items[0].data).toEqual({ date: "2025-01-01", marker: "restored" });
    const former = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(former.body.items[0].data.marker).toBe("original");
  });

  test("keeps existing data when a replace import fails after deleting the old rows", async () => {
    await request(app).post("/api/actuals/import").set("X-Test-User", "former-owner").send({
      mode: "replace",
      items: [{ date: "2025-02-01" }, { date: "invalid-fixture" }],
    }).expect(500);

    const list = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(list.body.items.map((row) => row.date)).toEqual(["2025-01-01"]);
  });

  test("authenticates before parsing JSON and enforces the route body limit", async () => {
    const oversized = { message: "x".repeat(33 * 1024) };
    await request(app).post("/api/nutrition/estimate").send(oversized).expect(401);
    await request(app).post("/api/nutrition/estimate").set("X-Test-User", "owner").send(oversized).expect(413);
  });

  test("does not serve legacy static upload URLs", async () => {
    await request(app).get("/api/uploads/photos/owner/2025-01-01/front.png").expect(404);
  });

  test("does not expose the experimental session API by default", async () => {
    await request(app).get("/api/v2/sessions/capabilities").set("X-Test-User", "owner").expect(404);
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
    await run(db, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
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
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .send({ changes: { sleep_h: 8 } }).expect(409);
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ mode: "replace", items: [{ date: "2026-03-09" }] }).expect(409);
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

  test("atomically merges concurrent fields and appends without losing sets", async () => {
    const date = "2026-04-10";
    const patch = (changes, append = false) => request(app)
      .patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "patch-owner")
      .send({ changes, append });
    const results = await Promise.all([
      patch({ sleep_h: 8 }),
      patch({ ride: { RPE: 5 } }),
      patch({ gym: { sets: [{ exercise: "Squat", reps: 8 }] } }, true),
      patch({ gym: { sets: [{ exercise: "Row", reps: 6 }] } }, true),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((result) => result.body.id)).size).toBe(1);
    expect(results[0].body).toMatchObject({ date, before: { sleep_h: null }, after: { sleep_h: 8 } });
    const response = await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", "patch-owner").expect(200);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].data).toMatchObject({ date, sleep_h: 8, ride: { RPE: 5 } });
    expect(response.body.items[0].data.gym.sets).toEqual(expect.arrayContaining([
      { exercise: "Squat", reps: 8 }, { exercise: "Row", reps: 6 },
    ]));
    expect(response.body.items[0].data.gym.sets).toHaveLength(2);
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
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "legacy-duplicates")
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
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "malformed-owner")
      .send({ changes: { sleep_h: 8 } }).expect(409);
    const created = await request(app).post("/api/actuals").set("X-Test-User", "legacy-gym")
      .send({ date, gym: "legacy text" }).expect(201);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "legacy-gym")
      .send({ changes: { gym: { sets: [{ exercise: "Row" }] } }, append: true }).expect(409);
    const stored = await request(app).get(`/api/actuals/${created.body.id}`)
      .set("X-Test-User", "legacy-gym").expect(200);
    expect(stored.body.item.data.gym).toBe("legacy text");
  });

  test("preserves untouched legacy fields on a partial update", async () => {
    const date = "2026-06-11";
    const original = { date, gym: { sets: [], volume_kg: 321, legacy: "keep" }, custom: { flag: true } };
    const created = await request(app).post("/api/actuals").set("X-Test-User", "partial-owner")
      .send(original).expect(201);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "partial-owner")
      .send({ changes: { sleep_h: 8 } }).expect(200);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", "partial-owner")
      .send({ changes: { gym: { volume_kg: 10 } } }).expect(400);
    const row = await promisify(db.get.bind(db))("SELECT data FROM actuals WHERE id = ?", [created.body.id]);
    expect(JSON.parse(row.data)).toEqual({ ...original, sleep_h: 8 });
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
    const created = await create({
      date, sleep_h: 24, gym: { sets: [{ exercise: "Row", reps: "", load: 0 }] },
      ride: { RPE: 10, HR_drift_pct: -3 }, nutrition: { totals_kcal: null },
    }).expect(201);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .send({ changes: { gym: { sets: [{ exercise: "Squat", reps: -1 }] } }, append: true }).expect(400);
    await request(app).put(`/api/actuals/${created.body.id}`).set("X-Test-User", user)
      .send({ date, sleep_h: 25 }).expect(400);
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
      .send({ mode: "merge", items: [data] }).expect(200);
    const row = (await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200)).body.items[0];
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .send({ changes: { ride: { RPE: 5 } } }).expect(200);
    const reordered = { ...data, notes: "kept", gym: {
      sets: [...data.gym.sets].reverse().map(({ exercise, reps }) => ({ reps, exercise })),
    } };
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send(reordered).expect(200);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send({ ...reordered, sleep_h: 31 }).expect(400);
    await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
      .send({ changes: { gym: { sets: [{ exercise: "Third", reps: -2 }] } }, append: true }).expect(400);
  });

  test.each(["reps", "load"])("binds legacy %s exceptions to unchanged sets", async (field) => {
    const user = `legacy-set-${field}`;
    const date = "2026-08-03";
    const sets = [{ exercise: "Row", [field]: -2 }, { exercise: "Squat", [field]: 4 }];
    const data = { date, gym: { sets } };
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [data] }).expect(200);
    const row = (await request(app).get(`/api/actuals?from=${date}&to=${date}`)
      .set("X-Test-User", user).expect(200)).body.items[0];
    for (const invalidSets of [
      [{ exercise: "Row", [field]: 8 }, { exercise: "Squat", [field]: -2 }],
      [{ ...sets[0], notes: "changed set" }, sets[1]],
      [sets[0], sets[0], sets[1]],
    ]) {
      await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
        .send({ ...data, gym: { sets: invalidSets } }).expect(400);
      await request(app).patch(`/api/actuals/by-date/${date}`).set("X-Test-User", user)
        .send({ changes: { gym: { sets: invalidSets } } }).expect(400);
    }
    const stored = await request(app).get(`/api/actuals/${row.id}`)
      .set("X-Test-User", user).expect(200);
    expect(stored.body.item.data).toEqual(row.data);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send({ ...data, gym: { sets: [sets[1], sets[0]] } }).expect(200);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send({ ...data, gym: { sets: [{ ...sets[0], [field]: 8 }, sets[1]] } }).expect(200);
  });

  test("keeps historical dates editable by ID without admitting new invalid dates", async () => {
    const user = "legacy-date";
    await request(app).post("/api/actuals/import").set("X-Test-User", user)
      .send({ items: [{ date: "legacy-date", notes: "old" }] }).expect(200);
    const row = (await request(app).get("/api/actuals").set("X-Test-User", user).expect(200)).body.items[0];
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send({ date: "legacy-date", notes: "edited" }).expect(200);
    await request(app).put(`/api/actuals/${row.id}`).set("X-Test-User", user)
      .send({ date: "2026-02-30", notes: "edited" }).expect(400);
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

test("atomic appends remain intact across separate SQLite connections", async () => {
  const { patchDay } = require("../services/actuals");
  const dir = mkdtempSync(path.join(tmpdir(), "metriccore-actuals-"));
  const file = path.join(dir, "test.sqlite");
  const first = new sqlite3.Database(file);
  const second = new sqlite3.Database(file);
  first.configure("busyTimeout", 5000);
  second.configure("busyTimeout", 5000);
  try {
    await promisify(first.run.bind(first))("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
    const updates = Array.from({ length: 10 }, (_, index) =>
      patchDay(index % 2 ? first : second, "synthetic", "2026-07-10",
        { gym: { sets: [{ exercise: `set-${index}` }] } }, true));
    await Promise.all(updates);
    const rows = await promisify(first.all.bind(first))("SELECT data FROM actuals");
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].data).gym.sets.map((set) => set.exercise).sort())
      .toEqual(Array.from({ length: 10 }, (_, index) => `set-${index}`));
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

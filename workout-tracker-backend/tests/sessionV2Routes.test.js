const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { all, run } = require("../services/dailyPlanStore");
const { version: actualVersion } = require("../services/actuals");
const createRouter = require("../routes/sessionV2Routes");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Test-User")
    ? { userId: req.get("X-Test-User") } : (res.sendStatus(401), null),
}));

let db, api;
const date = "2026-12-25";
const plan = { version: "DAY_PLAN v2", date, status: "planned",
  sessions: [{ session_id: "plan", sport: "strength", exercises: [] }] };
const actual = { version: "DAILY_ACTUALS v2", date,
  sessions: [{ session_id: "actual", sport: "strength", planned_session_id: "plan", sets: [] }] };

beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
  api = request(express().use(express.json()).use("/api/v2/sessions", createRouter(db)));
});
afterEach(() => new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve())));
const get = (path, user = "one") => api.get(`/api/v2/sessions${path}`).set("X-Test-User", user);
const put = (path, body, rev = "0") => api.put(`/api/v2/sessions${path}`)
  .set("X-Test-User", "one").set("If-Match", rev).send(body);

test("requires authentication and revisions while isolating linked plan and actual days", async () => {
  await api.get("/api/v2/sessions/capabilities").expect(401);
  await get("/capabilities").expect(200).expect(({ body }) =>
    expect(body.versions).toContain("DAY_PLAN v2"));
  await api.put(`/api/v2/sessions/plans/${date}`).set("X-Test-User", "one").send(plan).expect(400);
  await put(`/plans/${date}`, plan, "bad").expect(400);
  const saved = await put(`/plans/${date}`, plan).expect(200);
  await put(`/plans/${date}`, plan).expect(409);
  await put(`/actuals/${date}`, actual).expect(200);
  await get(`/actuals/${date}`).expect(200).expect(({ body }) => expect(body.day).toEqual(actual));
  await get(`/plans/${date}`, "two").expect(200, { day: null, revision: 0 });
  await put(`/plans/${date}`, { ...plan, date: "2026-12-26" }, String(saved.body.revision)).expect(400);
  await get("/plans/2026-02-30").expect(400);
});

test("does not present a legacy day as an empty v2 day", async () => {
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["one", date, "{}"]);
  await get(`/actuals/${date}`).expect(409);
  await put(`/actuals/${date}`, { ...actual, sessions: [] }).expect(409);
  await get(`/actuals/${date}`, "two").expect(200, { day: null, revision: 0 });
});

test("validates newly entered day-level measurements and preserves unknown data", async () => {
  await put(`/actuals/${date}`, { ...actual, observations: { sleep_h: 25 } }).expect(400);
  await put(`/actuals/${date}`, { ...actual, nutrition: { totals_P_g: -1 } }).expect(400);
  await put(`/plans/${date}`, { ...plan, nutrition: { day_targets: { fat_g: -1 } } }).expect(400);
  const saved = await put(`/actuals/${date}`, { ...actual, sessions: [], observations: {
    sleep_h: 0, unknown: { retained: true },
  }, nutrition: { totals_P_g: null } }).expect(200);
  expect(saved.body.day.observations).toEqual({ sleep_h: 0, unknown: { retained: true } });
  expect(saved.body.day.nutrition).toEqual({ totals_P_g: null });
});

test("supports retry-safe provider imports and explicit plan moves", async () => {
  const saved = await put(`/plans/${date}`, plan).expect(200);
  await put(`/actuals/${date}`, actual).expect(200);
  const preview = await api.post(`/api/v2/sessions/plans/${date}/move-preview`).set("X-Test-User", "one")
    .set("If-Match", String(saved.body.revision))
    .send({ destination: "2026-12-26", targetRevision: 0, swap: false }).expect(200);
  await api.post(`/api/v2/sessions/plans/${date}/move`).set("X-Test-User", "one")
    .set("If-Match", String(saved.body.revision))
    .send({ destination: "2026-12-26", targetRevision: 0, swap: false }).expect(400);
  const moved = await api.post(`/api/v2/sessions/plans/${date}/move`).set("X-Test-User", "one")
    .set("If-Match", String(saved.body.revision))
    .send({ destination: "2026-12-26", targetRevision: 0, swap: false, affectedLinks: preview.body.affectedLinks }).expect(200);
  expect(moved.body.day.sessions[0].session_id).toBe("plan");
  const session = { ...actual.sessions[0], session_id: "imported",
    provider_activity: { provider: "intervals", account_id: "a", external_id: "e" } };
  const send = () => api.post("/api/v2/sessions/actuals/import").set("X-Test-User", "one").send({ date, session });
  expect((await send().expect(200)).body.imported).toBe(true);
  expect((await send().expect(200)).body.imported).toBe(false);
  await api.post("/api/v2/sessions/actuals/import").set("X-Test-User", "one")
    .send({ date, session: { ...session, notes: "changed" } }).expect(409);
});

test("reads a user-scoped mixed timeline without projecting v2 into legacy data", async () => {
  const savedPlan = await put(`/plans/${date}`, plan).expect(200);
  const savedActual = await put(`/actuals/${date}`, actual).expect(200);
  const legacyDate = "2026-12-24";
  await run(db, "INSERT INTO daily_plans(user_id,date,data,revision) VALUES(?,?,?,?)",
    ["one", legacyDate, JSON.stringify({ version: "DAY_PLAN v1", date: legacyDate }), 7]);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["one", legacyDate, JSON.stringify({ date: legacyDate, gym: { done: true } })]);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["one", legacyDate, JSON.stringify({ date: legacyDate, ride: { done: true } })]);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["two", "2026-12-26", JSON.stringify({ date: "2026-12-26" })]);

  const first = await get("/timeline?kind=actual&limit=1").expect(200);
  expect(first.body).toEqual({ kind: "actual", items: [{
    date, source: "v2", legacy_id: null, revision: savedActual.body.revision, data: actual,
  }], pagination: { limit: 1, offset: 0, total: 3, hasMore: true, nextOffset: 1 } });
  const rest = await get("/timeline?kind=actual&limit=2&offset=1").expect(200);
  expect(rest.body.items.map((item) => item.source)).toEqual(["legacy", "legacy"]);
  expect(rest.body.items.map((item) => item.legacy_id)).toEqual([1, 2]);
  expect(rest.body.items.map((item) => item.data)).toEqual([
    { date: legacyDate, gym: { done: true } }, { date: legacyDate, ride: { done: true } },
  ]);
  const [legacyRow] = await all(db, "SELECT id, date, data, mutation_revision FROM actuals WHERE id = 1");
  expect(rest.body.items[0].revision).toBe(actualVersion(legacyRow));
  expect(rest.body.pagination).toMatchObject({ total: 3, hasMore: false, nextOffset: null });
  const plans = await get(`/timeline?kind=plan&from=${legacyDate}&to=${date}`).expect(200);
  expect(plans.body.items).toEqual([
    { date, source: "v2", legacy_id: null, revision: savedPlan.body.revision, data: plan },
    { date: legacyDate, source: "legacy", legacy_id: null, revision: 1,
      data: { version: "DAY_PLAN v1", date: legacyDate } },
  ]);
  await get(`/timeline?kind=actual&from=${date}&to=${date}`).expect(200)
    .expect(({ body }) => expect(body.pagination.total).toBe(1));
  await get("/timeline?kind=actual", "two").expect(200)
    .expect(({ body }) => expect(body.items.map((item) => item.date)).toEqual(["2026-12-26"]));
});

test("does not label misplaced v2 data as a legacy timeline item or export", async () => {
  await get("/capabilities").expect(200);
  const misplaced = { version: "DAILY_ACTUALS v2", date, sessions: [] };
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["one", date, JSON.stringify(misplaced)]);
  await get("/timeline?kind=actual").expect(409).expect(({ body }) =>
    expect(body.code).toBe("SESSION_V2_UPGRADE_REQUIRED"));
  await get("/export").expect(409);
  await get("/timeline?kind=actual", "two").expect(200)
    .expect(({ body }) => expect(body.items).toEqual([]));
});

test("rejects malformed timeline queries and reports invalid stored data", async () => {
  for (const query of [
    "", "?kind=other", "?kind=actual&limit=0", "?kind=plan&limit=101",
    "?kind=plan&offset=-1", "?kind=actual&offset=9007199254740992",
    "?kind=actual&from=2026-02-30", "?kind=actual&from=2026-12-25&to=2026-12-24",
  ]) await get(`/timeline${query}`).expect(400);
  await get("/capabilities").expect(200);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["one", date, "not json"]);
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await get("/timeline?kind=actual").expect(500, { error: "Session request failed." });
  } finally {
    log.mockRestore();
  }
});

test("exports both versions for the authenticated user without presenting it as a backup", async () => {
  await put(`/plans/${date}`, plan).expect(200);
  await put(`/actuals/${date}`, actual).expect(200);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["one", "2026-12-24", JSON.stringify({ date: "2026-12-24", sleep_h: 7 })]);
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
    ["two", "2026-12-24", JSON.stringify({ date: "2026-12-24", sleep_h: 9 })]);
  const exported = await get("/export").expect(200);
  expect(exported.headers["cache-control"]).toContain("no-store");
  expect(exported.body.version).toBe("SESSION_DATA_EXPORT v1");
  expect(exported.body.limitations[0]).toContain("Not a restorable backup");
  expect(exported.body.plans.map((item) => item.data)).toEqual([plan]);
  expect(exported.body.actuals.map((item) => item.data)).toEqual([
    actual, { date: "2026-12-24", sleep_h: 7 },
  ]);
  expect((await get("/export", "two").expect(200)).body.actuals).toHaveLength(1);
});

test("fails the entire export rather than truncating oversized datasets", async () => {
  await get("/capabilities").expect(200);
  await run(db, `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 10001)
    INSERT INTO actuals(user_id,date,data) SELECT 'one', '2026-12-24', '{}' FROM n`);
  await get("/export").expect(413, { error: "Session export exceeds the size limit." });
});

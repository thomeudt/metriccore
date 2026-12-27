const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { all, run } = require("../services/dailyPlanStore");
const legacyPlans = require("../services/dailyPlanStore");
const { patchDay } = require("../services/actuals");
const { version: actualVersion } = require("../services/actuals");
const { saveWorkout, saveScheduledWorkout } = require("../services/plannerStore");
const createRouter = require("../routes/sessionV2Routes");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Test-User")
    ? { userId: req.get("X-Test-User") } : (res.sendStatus(401), null),
}));

let db, api, fetchImpl, previousCutover, previousV2Flag;
const date = "2026-12-25";
const plan = { version: "DAY_PLAN v2", date, status: "planned",
  sessions: [{ session_id: "plan", sport: "strength", exercises: [] }] };
const actual = { version: "DAILY_ACTUALS v2", date,
  sessions: [{ session_id: "actual", sport: "strength", planned_session_id: "plan", sets: [] }] };

beforeEach(async () => {
  previousCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  previousV2Flag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "1900-01-01";
  process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = "true";
  db = new sqlite3.Database(":memory:");
  await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
  await run(db, "CREATE TABLE session_installation_policy (id INTEGER PRIMARY KEY, default_format TEXT NOT NULL)");
  await run(db, "INSERT INTO session_installation_policy VALUES (1, 'v1')");
  fetchImpl = jest.fn();
  api = request(express().use(express.json()).use("/api/v2/sessions", createRouter(db, Promise.resolve(true), {
    fetchImpl, loadIntervalsConfig: async () => ({ athleteId: "athlete", apiKey: "test-key", workoutType: "WORKOUT" }),
  })));
});
afterEach(async () => {
  if (previousCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = previousCutover;
  if (previousV2Flag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = previousV2Flag;
  await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
});
const get = (path, user = "one") => api.get(`/api/v2/sessions${path}`).set("X-Test-User", user);
const put = (path, body, rev = "0") => api.put(`/api/v2/sessions${path}`)
  .set("X-Test-User", "one").set("If-Match", rev).send(body);
const uploaded = (id) => async (_url, options) =>
  ({ ok: true, json: async () => ({ id, uid: JSON.parse(options.body).uid }) });

test("persists the installation default even when legacy data is later removed", async () => {
  const { getPolicy } = require("../services/sessionCutover");
  const installation = new sqlite3.Database(":memory:");
  try {
    await run(installation, "CREATE TABLE daily_plans (user_id TEXT, date TEXT, data TEXT)");
    await run(installation, "INSERT INTO daily_plans VALUES ('one', '2026-12-24', '{}')");
    delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    expect(await getPolicy(installation)).toEqual({ cutover_date: null, default_format: "v1" });
    await run(installation, "DELETE FROM daily_plans");
    expect(await getPolicy(installation)).toEqual({ cutover_date: null, default_format: "v1" });
  } finally {
    await new Promise((resolve, reject) => installation.close((error) => error ? reject(error) : resolve()));
  }
});

test("blocks legacy writes at the cutover while retaining mixed days", async () => {
  const future = "2026-12-26";
  const before = "2026-12-24";
  delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  await get("/capabilities").expect(200).expect(({ body }) => expect(body.cutover_date).toBeNull());
  const oldPlan = { version: "DAY_PLAN v1", date: future, status: "planned",
    gym: { planned: false, targets: [] }, ride: { planned: false } };
  const oldRevision = await legacyPlans.save(db, "one", oldPlan, 0);
  await put(`/actuals/${future}`, { ...actual, date: future, sessions: [] }).expect(409)
    .expect(({ body }) => expect(body.code).toBe("SESSION_V1_REQUIRED"));

  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = date;
  await get("/capabilities").expect(200).expect(({ body }) => expect(body.cutover_date).toBe(date));
  await expect(legacyPlans.save(db, "one", { ...oldPlan, date }, 0))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  await expect(patchDay(db, "one", date, {}, false, "0"))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  await expect(patchDay(db, "one", before, {}, false, "0")).resolves.toMatchObject({ date: before });
  const saved = await put(`/actuals/${future}`, { ...actual, date: future, sessions: [] }).expect(200);
  await expect(legacyPlans.save(db, "one", { ...oldPlan, plan_notes: "still v1" }, oldRevision))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  await expect(legacyPlans.remove(db, "one", future, oldRevision))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  await expect(legacyPlans.move(db, "one", future, before, oldRevision, 0, false))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  const timeline = await get(`/timeline?kind=actual&from=${before}&to=${future}`).expect(200);
  expect(timeline.body.items.map((item) => [item.date, item.source])).toEqual([[future, "v2"], [before, "legacy"]]);

  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2027-01-01";
  const updated = await put(`/actuals/${future}`, saved.body.day, String(saved.body.revision)).expect(200);
  delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  await put(`/actuals/${future}`, updated.body.day, String(updated.body.revision)).expect(200);
  await put(`/actuals/${date}`, { ...actual, sessions: [] }).expect(409);
  await get(`/actuals/${future}`).expect(200).expect(({ body }) => expect(body.day.version).toBe("DAILY_ACTUALS v2"));
});

test("fails closed for invalid cutover configuration", async () => {
  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2026-02-30";
  await get("/capabilities").expect(503).expect(({ body }) =>
    expect(body.code).toBe("SESSION_CUTOVER_UNAVAILABLE"));
  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = date;
  delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  await get("/capabilities").expect(200).expect(({ body }) => expect(body.cutover_date).toBe(date));
});

test("rejects moving an existing legacy plan across the cutoff", async () => {
  const before = "2026-12-24";
  const after = "2026-12-26";
  const legacy = { version: "DAY_PLAN v1", date: before, status: "planned",
    gym: { planned: false, targets: [] }, ride: { planned: false } };
  await get("/capabilities").expect(200);
  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = date;
  const revision = await legacyPlans.save(db, "one", legacy, 0);
  await expect(legacyPlans.move(db, "one", before, after, revision, 0, false))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_REQUIRED" });
  const timeline = await get(`/timeline?kind=plan&from=${before}&to=${after}`).expect(200);
  expect(timeline.body.items).toHaveLength(1);
  expect(timeline.body.items[0]).toMatchObject({ date: before, source: "legacy" });
});

test("requires authentication and revisions while isolating linked plan and actual days", async () => {
  await api.get("/api/v2/sessions/capabilities").expect(401);
  await get("/capabilities").expect(200).expect(({ body }) => {
    expect(body.versions).toContain("DAY_PLAN v2");
    expect(body.write_access).toBe("experimental");
    expect(body.write_operations).toEqual({
      plan: "experimental", actual: "experimental", import: "experimental",
      workout_link: "experimental", move: "experimental", workout_sync: "experimental",
      workout_recovery: "experimental",
    });
  });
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

test("reads a bounded week completely and separately for the authenticated user", async () => {
  await api.get("/api/v2/sessions/week?from=2026-12-21&to=2026-12-27").expect(401);
  await get("/capabilities").expect(200);
  for (let i = 0; i < 101; i++) {
    await run(db, "INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
      ["one", "2026-12-24", JSON.stringify({ date: "2026-12-24", gym: { done: false } })]);
  }
  await run(db, "INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
    ["two", "2026-12-24", JSON.stringify({ date: "2026-12-24" })]);
  await put(`/plans/${date}`, plan).expect(200);
  await put(`/actuals/${date}`, actual).expect(200);
  const response = await get("/week?from=2026-12-21&to=2026-12-27").expect(200);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.body.actuals).toHaveLength(102);
  expect(response.body.actuals.filter((entry) => entry.source === "legacy")).toHaveLength(101);
  expect(Object.keys(response.body.byDate)).toHaveLength(7);
  expect((await get("/week?from=2026-12-21&to=2026-12-27", "two")).body.actuals).toHaveLength(1);
  await get("/week?from=2026-12-21&to=2026-12-28").expect(400);
  await get("/week?from=2026-02-30&to=2026-03-01").expect(400);
  await get("/week?from=2026-12-27&to=2026-12-21").expect(400);
});

test("includes the same strategic plan fields used by the dashboard", async () => {
  await run(db, "CREATE TABLE user_settings (user_id TEXT, plan_id TEXT)");
  await run(db, "CREATE TABLE masterplan_versions (user_id TEXT, plan_id TEXT, version INTEGER, created_at TEXT, snapshot TEXT)");
  const variant = { id: "synthetic", data: {
    training: { macrocycle: [{ name: "Basis", start_date: "2026-12-01", end_date: "2026-12-31" }],
      weekly_template: { friday: { type: "gym", session: "Upper A" } } },
    goals: { long_term_weight_goal_kg: 75, milestones: [
      { date: "2026-12-31", label: "Ziel", targets: { weight_kg_max: 80 } },
    ] },
  } };
  await run(db, "INSERT INTO user_settings VALUES (?, ?)", ["one", "synthetic"]);
  await run(db, "INSERT INTO masterplan_versions VALUES (?, ?, ?, ?, ?)",
    ["one", "synthetic", 2, "2026-01-01", JSON.stringify(variant)]);
  const response = await get("/week?from=2026-12-21&to=2026-12-27").expect(200);
  expect(response.body.byDate[date]).toMatchObject({
    macro_phase: { name: "Basis" }, macro_phase_progress: { total_days: 31, elapsed_days: 25 },
    macrocycle: [{ name: "Basis" }], milestones: [{ label: "Ziel" }],
    cycle_goal: { label: "Ziel", targets: { weight_kg_max: 80 } }, long_term_weight_goal_kg: 75,
    training_day: { template: { session: "Upper A" } },
  });
});

test("does not present a legacy day as an empty v2 day", async () => {
  await run(db, "INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["one", date, "{}"]);
  const message = "This day is stored in v1 and cannot be accessed as v2.";
  await get(`/actuals/${date}`).expect(409).expect(({ body }) => expect(body.error).toBe(message));
  await put(`/actuals/${date}`, { ...actual, sessions: [] }).expect(409)
    .expect(({ body }) => expect(body.error).toBe(message));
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

test("synchronizes two cycling sessions with distinct event identities and revision checks", async () => {
  const day = { ...plan, sessions: ["ride-1", "ride-2"].map((session_id, index) =>
    ({ session_id, sport: "cycling", start_time: index ? "17:15" : "06:30", exercises: [] })) };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  let saved = (await put(`/plans/${date}`, day).expect(200)).body;
  for (const id of ["ride-1", "ride-2"]) {
    saved = (await put(`/plans/${date}/sessions/${id}/workout-link`, { link: { workout_id: "wk" } },
      String(saved.revision)).expect(200)).body;
  }
  const calls = [];
  fetchImpl.mockImplementation(async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return { ok: true, json: async () => ({ id: calls.length + 100, uid: body.uid }) };
  });
  const sync = (id, rev, body = { confirmed: true }) => api
    .post(`/api/v2/sessions/plans/${date}/sessions/${id}/workout-sync`)
    .set("X-Test-User", "one").set("If-Match", String(rev)).send(body);
  await sync("ride-1", saved.revision, {}).expect(400);
  await sync("ride-1", saved.revision,
    { confirmed: true, athlete_id: "different", workout_type: "WORKOUT" }).expect(409);
  await sync("ride-1", saved.revision,
    { confirmed: true, athlete_id: "athlete", workout_type: "NOTE" }).expect(409);
  await sync("ride-1", saved.revision,
    { confirmed: true, reviewed_operation: { operation_id: "stale", state: "completed" } }).expect(409);
  expect(fetchImpl).not.toHaveBeenCalled();
  const first = (await sync("ride-1", saved.revision,
    { confirmed: true, athlete_id: "athlete", workout_type: "WORKOUT", reviewed_operation: null }).expect(200)).body;
  await sync("ride-1", first.revision, { confirmed: true, reviewed_operation: null }).expect(409);
  await sync("ride-2", saved.revision).expect(409);
  const second = (await sync("ride-2", first.revision).expect(200)).body;
  expect(calls).toHaveLength(2);
  expect(calls[0].url).toContain("upsertOnUid=true");
  expect(calls[0].body.uid).not.toBe(calls[1].body.uid);
  expect(calls.map(({ body }) => body.start_date_local)).toEqual([`${date}T06:30:00`, `${date}T17:15:00`]);
  expect(second.day.sessions.map((session) => session.workout_link.event_id)).toEqual([101, 102]);
  expect(calls.every(({ body }) => body.file_contents === "<workout/>")).toBe(true);
});

test.each(["different UID", "missing UID", "mismatched read", "missing read UID", "failed verification"])(
  "verifies a successful upload before linking when the provider returns %s", async (scenario) => {
    const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
    await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
    const saved = (await put(`/plans/${date}`, day).expect(200)).body;
    const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
      String(saved.revision)).expect(200)).body;
    let uid;
    fetchImpl.mockImplementationOnce(async (_url, options) => {
      uid = JSON.parse(options.body).uid;
      return { ok: true, json: async () => scenario === "different UID" ? { id: 25, uid: "other" } : { id: 25 } };
    });
    if (scenario === "missing UID") {
      fetchImpl.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ id: 25, uid }) }));
    } else if (scenario === "mismatched read") {
      fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 26, uid: "other" }) });
    } else if (scenario === "missing read UID") {
      fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25 }) });
    } else if (scenario === "failed verification") {
      fetchImpl.mockRejectedValueOnce(new Error("synthetic read failure"));
    }
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const path = `/plans/${date}/sessions/ride/workout-sync`;
      const response = await api.post(`/api/v2/sessions${path}`).set("X-Test-User", "one")
        .set("If-Match", String(linked.revision)).send({ confirmed: true })
        .expect(scenario === "missing UID" ? 200 : 502);
      if (scenario === "missing UID") {
        expect(response.body.day.sessions[0].workout_link).toMatchObject({ uid, event_id: 25 });
      } else {
        expect((await get(path).expect(200)).body.operation.state).toBe("uncertain");
        expect((await get(`/plans/${date}`).expect(200)).body.day.sessions[0].workout_link).toEqual({ workout_id: "wk" });
        expect(await all(db, "SELECT * FROM planner_scheduled_workouts WHERE user_id = ?", ["one"])).toEqual([]);
      }
      expect(fetchImpl).toHaveBeenCalledTimes(scenario === "different UID" ? 1 : 2);
    } finally {
      log.mockRestore();
    }
  },
);

test("blocks uncertain retries and only reconciles the exact verified event", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/plans/${date}/sessions/ride/workout-sync`;
  const post = () => api.post(`/api/v2/sessions${path}`).set("X-Test-User", "one")
    .set("If-Match", String(linked.revision)).send({ confirmed: true });
  fetchImpl.mockRejectedValueOnce(new Error("synthetic response lost"));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await post().expect(502).expect(({ body }) => expect(body.code).toBe("WORKOUT_SYNC_UNCERTAIN"));
    const status = (await get(path).expect(200)).body.operation;
    expect(status.state).toBe("uncertain");
    await post().expect(409);
    await put(`/plans/${date}`, linked.day, String(linked.revision)).expect(409);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const reconcile = () => api.post(`/api/v2/sessions${path}/reconcile`).set("X-Test-User", "one")
      .send({ confirmed: true, event_id: 17 });
    await api.post(`/api/v2/sessions${path}/reconcile`).set("X-Test-User", "one")
      .send({ confirmed: true, event_id: 17, operation_id: "stale" }).expect(409);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const event = { id: 17, uid: status.uid, start_date_local: `${date}T00:00:00`,
      name: "Synthetic ride", category: "WORKOUT" };
    fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => event })
      .mockResolvedValueOnce({ ok: true, text: async () => "<other/>" });
    await reconcile().expect(409);
    fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => event })
      .mockResolvedValueOnce({ ok: true, text: async () => "<workout/>" });
    const result = await reconcile().expect(200);
    expect(result.body.day.sessions[0].workout_link).toMatchObject({ uid: status.uid, event_id: 17 });
    expect((await get(path).expect(200)).body.operation.state).toBe("completed");
  } finally {
    log.mockRestore();
  }
});

test("serializes concurrent uploads and verifies an existing event before updating it", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/plans/${date}/sessions/ride/workout-sync`;
  const post = (rev) => api.post(`/api/v2/sessions${path}`).set("X-Test-User", "one")
    .set("If-Match", String(rev)).send({ confirmed: true });
  let release, started;
  const begun = new Promise((resolve) => { started = resolve; });
  fetchImpl.mockImplementationOnce(() => {
    started();
    return new Promise((resolve) => { release = resolve; });
  });
  const firstRequest = post(linked.revision).then((response) => response);
  await begun;
  const pending = (await get(path).expect(200)).body.operation;
  expect(pending.state).toBe("inflight");
  await expect(saveScheduledWorkout(db, "one", {
    uid: pending.uid, date, workout_id: "wk", event_id: 25,
  })).rejects.toMatchObject({ status: 409 });
  await api.post(`/api/v2/sessions${path}/cancel-prepared`).set("X-Test-User", "one")
    .send({ operation_id: pending.operation_id, confirmed: true }).expect(409);
  await api.post(`/api/v2/sessions${path}/release`).set("X-Test-User", "one")
    .send({ operation_id: pending.operation_id, confirmed: true, provider_inspected: true,
      prior_processes_stopped: true, acknowledge_delayed_write: true }).expect(409);
  await post(linked.revision).expect(409);
  await put(`/plans/${date}`, linked.day, String(linked.revision)).expect(409);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  release({ ok: true, json: async () => ({ id: 25, uid: pending.uid }) });
  const first = await firstRequest;
  expect(first.status).toBe(200);
  const uid = first.body.day.sessions[0].workout_link.uid;

  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid: "other" }) });
  await post(first.body.revision).expect(409);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect((await get(path).expect(200)).body.operation.state).toBe("failed");
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid }) })
    .mockImplementationOnce(uploaded(25));
  const retry = await post(first.body.revision).expect(200);
  expect(retry.body.day.sessions[0].workout_link).toMatchObject({ uid, event_id: 25 });
  expect(JSON.parse(fetchImpl.mock.calls[3][1].body).uid).toBe(uid);
  await get(path, "two").expect(404);
});

test("manually releases an interrupted upload only with explicit risk acknowledgements and preserves its UID", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/api/v2/sessions/plans/${date}/sessions/ride/workout-sync`;
  const send = () => api.post(path).set("X-Test-User", "one").set("If-Match", String(linked.revision))
    .send({ confirmed: true });
  fetchImpl.mockRejectedValueOnce(new Error("synthetic response lost"));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await send().expect(502);
    await run(db, "UPDATE session_v2_workout_sync SET state='inflight' WHERE user_id='one' AND session_id='ride'");
    const operation = (await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation;
    const body = { operation_id: operation.operation_id, confirmed: true, provider_inspected: true,
      prior_processes_stopped: true, acknowledge_delayed_write: true };
    const release = (user, payload) => api.post(`${path}/release`).set("X-Test-User", user).send(payload);
    await release("one", { ...body, acknowledge_delayed_write: false }).expect(400);
    await release("two", body).expect(409);
    await release("one", { ...body, operation_id: "other" }).expect(409);
    await release("one", body).expect(200, { released: true, external_outcome: "unknown" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect((await get(`/plans/${date}`).expect(200)).body).toEqual(linked);
    expect((await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation.state).toBe("released");
    fetchImpl.mockImplementationOnce(uploaded(25));
    await send().expect(200);
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).uid).toBe(operation.uid);
  } finally {
    log.mockRestore();
  }
});

test.each(["upload", "delete"])("cancels a prepared %s atomically before a provider write", async (kind) => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/api/v2/sessions/plans/${date}/sessions/ride/workout-sync`;
  fetchImpl.mockImplementationOnce(uploaded(25));
  const synced = (await api.post(path).set("X-Test-User", "one").set("If-Match", String(linked.revision))
    .send({ confirmed: true }).expect(200)).body;
  const uid = synced.day.sessions[0].workout_link.uid;
  let release, started;
  const begun = new Promise((resolve) => { started = resolve; });
  fetchImpl.mockImplementationOnce(() => {
    started();
    return new Promise((resolve) => { release = resolve; });
  });
  const running = api.post(kind === "delete" ? `${path}/delete` : path).set("X-Test-User", "one")
    .set("If-Match", String(synced.revision))
    .send(kind === "delete" ? { confirmed: true, athlete_id: "athlete", uid, event_id: 25 } : { confirmed: true })
    .then((response) => response);
  await begun;
  const status = (await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation;
  expect(status.state).toBe("prepared");
  await api.post(`${path}/cancel-prepared`).set("X-Test-User", "two")
    .send({ operation_id: status.operation_id, confirmed: true }).expect(409);
  await api.post(`${path}/cancel-prepared`).set("X-Test-User", "one")
    .send({ operation_id: "incorrect", confirmed: true }).expect(409);
  await api.post(`${path}/cancel-prepared`).set("X-Test-User", "one")
    .send({ operation_id: status.operation_id, confirmed: true }).expect(200, { cancelled: true });
  release({ ok: true, json: async () => ({ id: 25, uid }) });
  expect((await running).status).toBe(409);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect((await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation.state).toBe("failed");
  await put(`/plans/${date}`, synced.day, String(synced.revision)).expect(200);
});

test("deletes only the reviewed event after approval, preserving the local workout", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/api/v2/sessions/plans/${date}/sessions/ride/workout-sync`;
  fetchImpl.mockImplementationOnce(uploaded(25));
  const synced = (await api.post(path).set("X-Test-User", "one").set("If-Match", String(linked.revision))
    .send({ confirmed: true }).expect(200)).body;
  const uid = synced.day.sessions[0].workout_link.uid;
  const remove = (body, revision = synced.revision) => api.post(`${path}/delete`).set("X-Test-User", "one")
    .set("If-Match", String(revision)).send({ athlete_id: "athlete", ...body });
  await remove({ uid, event_id: 25, confirmed: false }).expect(400);
  await remove({ uid, event_id: 25, athlete_id: "other", confirmed: true }).expect(409);
  await remove({ uid, event_id: 26, confirmed: true }).expect(409);
  await remove({ uid, event_id: 25, confirmed: true }, linked.revision).expect(409);
  await remove({ uid, event_id: 25, confirmed: true, reviewed_operation: null }).expect(409);
  await run(db, "UPDATE session_v2_workout_sync SET athlete_id='previous-account' WHERE user_id='one'");
  await remove({ uid, event_id: 25, confirmed: true }).expect(409);
  await run(db, "UPDATE session_v2_workout_sync SET athlete_id='athlete' WHERE user_id='one'");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid: "other" }) });
  await remove({ uid, event_id: 25, confirmed: true }).expect(409);
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid }) })
    .mockResolvedValueOnce({ ok: true, status: 204 });
  const result = await remove({ uid, event_id: 25, confirmed: true }).expect(200);
  expect(result.body.day.sessions[0].workout_link).toEqual({ workout_id: "wk" });
  expect(fetchImpl.mock.calls[3][1].method).toBe("DELETE");
  expect(await all(db, "SELECT * FROM planner_scheduled_workouts WHERE user_id = ?", ["one"])).toEqual([]);
  expect(await all(db, "SELECT workout_id FROM planner_workouts WHERE user_id = ?", ["one"]))
    .toEqual([{ workout_id: "wk" }]);
});

test("blocks a repeated delete after an uncertain result until provider absence is verified", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const path = `/api/v2/sessions/plans/${date}/sessions/ride/workout-sync`;
  fetchImpl.mockImplementationOnce(uploaded(25));
  const synced = (await api.post(path).set("X-Test-User", "one").set("If-Match", String(linked.revision))
    .send({ confirmed: true }).expect(200)).body;
  const uid = synced.day.sessions[0].workout_link.uid;
  const remove = () => api.post(`${path}/delete`).set("X-Test-User", "one")
    .set("If-Match", String(synced.revision)).send({ uid, athlete_id: "athlete", event_id: 25, confirmed: true });
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid }) })
    .mockRejectedValueOnce(new Error("synthetic response lost"));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await remove().expect(502);
    await remove().expect(409);
    await put(`/plans/${date}`, synced.day, String(synced.revision)).expect(409);
    expect((await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation)
      .toMatchObject({ operation_kind: "delete", state: "uncertain", event_id: 25 });
    const reconcile = (user = "one") => api.post(`${path}/reconcile`).set("X-Test-User", user)
      .send({ confirmed: true, event_id: 25 });
    await reconcile("two").expect(409);
    fetchImpl.mockResolvedValueOnce({ ok: true, status: 200 });
    await reconcile().expect(409);
    fetchImpl.mockResolvedValueOnce({ ok: false, status: 404 });
    const recovered = await reconcile().expect(200);
    expect(recovered.body.day.sessions[0].workout_link).toEqual({ workout_id: "wk" });
    expect((await get(`/plans/${date}/sessions/ride/workout-sync`).expect(200)).body.operation.state).toBe("completed");
  } finally {
    log.mockRestore();
  }
});

test("can delete a previously linked legacy event after the current account and identity are reviewed", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  await saveScheduledWorkout(db, "one", { uid: "old-uid", date, workout_id: "wk", event_id: 17 });
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`,
    { link: { workout_id: "wk", provider: "intervals", uid: "old-uid", event_id: 17 } },
    String(saved.revision)).expect(200)).body;
  const remove = (athleteId) => api.post(`/api/v2/sessions/plans/${date}/sessions/ride/workout-sync/delete`)
    .set("X-Test-User", "one").set("If-Match", String(linked.revision))
    .send({ confirmed: true, athlete_id: athleteId, uid: "old-uid", event_id: 17 });
  await remove("other").expect(409);
  expect(fetchImpl).not.toHaveBeenCalled();
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 17, uid: "old-uid" }) })
    .mockResolvedValueOnce({ ok: true, status: 204 });
  expect((await remove("athlete").expect(200)).body.day.sessions[0].workout_link).toEqual({ workout_id: "wk" });
});

test("rejects an ambiguous planned start time before any provider write", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", start_time: "morning", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  await api.post(`/api/v2/sessions/plans/${date}/sessions/ride/workout-sync`)
    .set("X-Test-User", "one").set("If-Match", String(linked.revision)).send({ confirmed: true }).expect(400);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("moves a plan locally and changes its external event only after separate approval", async () => {
  const day = { ...plan, sessions: [{ session_id: "ride", sport: "cycling", start_time: "08:00", exercises: [] }] };
  await saveWorkout(db, "one", "wk", { name: "Synthetic ride" }, "<workout/>");
  const saved = (await put(`/plans/${date}`, day).expect(200)).body;
  const linked = (await put(`/plans/${date}/sessions/ride/workout-link`, { link: { workout_id: "wk" } },
    String(saved.revision)).expect(200)).body;
  const send = (target, rev) => api.post(`/api/v2/sessions/plans/${target}/sessions/ride/workout-sync`)
    .set("X-Test-User", "one").set("If-Match", String(rev)).send({ confirmed: true });
  fetchImpl.mockImplementationOnce(uploaded(25));
  const synced = (await send(date, linked.revision).expect(200)).body;
  const uid = synced.day.sessions[0].workout_link.uid;
  const destination = "2026-12-26";
  const moveBody = { destination, targetRevision: 0, swap: false };
  const preview = (await api.post(`/api/v2/sessions/plans/${date}/move-preview`).set("X-Test-User", "one")
    .set("If-Match", String(synced.revision)).send(moveBody).expect(200)).body;
  const moved = (await api.post(`/api/v2/sessions/plans/${date}/move`).set("X-Test-User", "one")
    .set("If-Match", String(synced.revision)).send({ ...moveBody, affectedLinks: preview.affectedLinks }).expect(200)).body;
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(preview.affectedLinks[0].scheduled_event).toMatchObject({ date, event_id: 25 });
  fetchImpl.mockResolvedValueOnce({ ok: true, json: async () => ({ id: 25, uid }) })
    .mockImplementationOnce(uploaded(25));
  await send(destination, moved.revision).expect(200);
  expect(JSON.parse(fetchImpl.mock.calls[2][1].body)).toMatchObject({
    uid, start_date_local: `${destination}T08:00:00`,
  });
  const rows = await all(db, "SELECT date, uid, event_id FROM planner_scheduled_workouts WHERE user_id = ?", ["one"]);
  expect(rows).toEqual([{ date: destination, uid, event_id: 25 }]);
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

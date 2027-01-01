const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Test-User")
    ? {
      userId: req.get("X-Test-User"),
      authMethod: req.get("X-Health-Read") ? "oidc_access_token" : "oidc_browser",
      scopes: req.get("X-Health-Read") ? ["health:read"] : [],
    }
    : (res.sendStatus(401), null),
}));
const createRouter = require("../routes/coachingContextRoutes");
const { initialize: initializeHealth } = require("../services/healthObservationStore");

let db, app, run, all, previousCutover, previousV2Flag;
beforeEach(async () => {
  previousCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  previousV2Flag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  db = new sqlite3.Database(":memory:");
  run = promisify(db.run.bind(db));
  all = promisify(db.all.bind(db));
  await run("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
  app = express();
  app.use(createRouter(db, () => new Date("2026-03-15T12:00:00Z")));
});
afterEach(async () => {
  if (previousCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = previousCutover;
  if (previousV2Flag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = previousV2Flag;
  await promisify(db.close.bind(db))();
});
const get = (user = "a") => request(app).get("/api/training/coaching-context")
  .query({ date: "2026-03-15", history_days: "28", planning_days: "7" }).set("X-Test-User", user);
const actual = (user, date, data) => run("INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
  [user, date, JSON.stringify({ date, ...data })]);

test("combines v2 sessions with legacy data using only explicit session links", async () => {
  process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2026-03-14";
  process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = "true";
  await run("CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
  const plan = { version: "DAY_PLAN v2", date: "2026-03-15", status: "planned", sessions: [
    { session_id: "one", sport: "cycling", objective: "Endurance", exercises: [
      { exercise_id: "squat", recorded_name: "Squat", sets: [{ type: "working", count: 3 }] },
    ] },
    { session_id: "two", sport: "cycling", exercises: [] },
  ] };
  const actualDay = { version: "DAILY_ACTUALS v2", date: "2026-03-14",
    observations: { sleep_h: 8, morning_weight_kg: 75,
      gym: { done: true, sets: [{ reps: 12, load: 100 }] },
      ride: { done: true, duration_min: 999 } }, sessions: [
      { session_id: "a1", sport: "cycling", planned_session_id: "two", sets: [], duration_min: 60,
        measured: { NP_W: "220", HR_drift_pct: 1, HF_drift_pct: 2 } },
      { session_id: "a2", sport: "strength", sets: [{ set_id: "s1", recorded_name: "Squat", reps: 8 }] },
    ] };
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "plan", plan.date, JSON.stringify(plan), 3]);
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "actual", actualDay.date, JSON.stringify(actualDay), 4]);
  await actual("a", "2026-03-13", { sleep_h: 6,
    gym: { done: true, session_type: "Upper", sets: [{ exercise: "Squat", reps: 6, load: 60 }] } });
  const response = await get().expect(200);
  expect(response.body.readiness).toMatchObject({
    sleep_h: { value: 8, date: actualDay.date }, weight_kg: { value: 75, source: "session_v2" },
  });
  expect(response.body.planning.today.sessions).toHaveLength(2);
  expect(response.body.planning.today.sessions[0]).toMatchObject({
    objective: "Endurance", exercises: [{ exercise_id: "squat", sets: [{ type: "working", count: 3 }] }],
  });
  expect(response.body.planning.recent_comparison[0].sessions).toEqual([
    { session_id: "one", linked_actuals: [] },
    { session_id: "two", linked_actuals: [{ date: actualDay.date, session_id: "a1" }] },
  ]);
  expect(response.body.planning.actual_sessions_v2).toHaveLength(2);
  expect(response.body.strength.legacy_aggregates_only).toBe(true);
  expect(response.body.strength.recent_sessions).toEqual([expect.objectContaining({ date: "2026-03-13" })]);
  expect(response.body.strength.v2_sessions.map((session) => session.session_id)).toEqual(["a2"]);
  expect(response.body.cycling.manual_observations).toEqual([]);
  expect(response.body.cycling.v2_sessions.map((session) => session.session_id)).toEqual(["a1"]);
  expect(response.body.cycling.v2_sessions[0].measured).toMatchObject({ np_w: null, decoupling_pct: null });
  expect(response.body.data_quality.invalid_observations).toEqual(expect.arrayContaining([
    expect.objectContaining({ session_id: "a1", field: "NP_W" }),
    expect.objectContaining({ session_id: "a1", field: "conflicting_drift_values" }),
  ]));
  expect(response.body.planning.mixed_training_summary.week).toMatchObject({ rides: 1, strength_sessions: 2 });
  expect(response.body.planning.mixed_training_summary).toMatchObject({
    week: { incomplete: false }, month: { incomplete: true, coverage_from: "2026-02-16" },
  });
  expect((await get("b").expect(200)).body.planning.actual_sessions_v2).toEqual([]);
});

test("excludes ambiguous mixed actual dates and rejects conflicting or invalid plans", async () => {
  await run("CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
  await run("CREATE TABLE daily_plans(user_id TEXT, date TEXT, data TEXT, revision INTEGER)");
  const day = { version: "DAILY_ACTUALS v2", date: "2026-03-15", observations: { sleep_h: 8 }, sessions: [] };
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "actual", day.date, JSON.stringify(day), 1]);
  await actual("a", day.date, { sleep_h: 5 });
  const ambiguous = await get().expect(200);
  expect(ambiguous.body.readiness.sleep_h).toBeNull();
  expect(ambiguous.body.data_quality.duplicate_dates).toEqual([{ date: day.date, count: 2 }]);
  expect(ambiguous.body.planning.actual_sessions_v2).toEqual([]);
  expect(ambiguous.body.planning.mixed_training_summary.week.incomplete).toBe(true);
  const plan = { version: "DAY_PLAN v2", date: day.date, status: "planned", sessions: [] };
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "plan", plan.date, JSON.stringify(plan), 1]);
  await run("INSERT INTO daily_plans VALUES (?, ?, ?, ?)", ["a", plan.date, JSON.stringify({ date: plan.date }), 1]);
  expect((await get().expect(409)).body.code).toBe("AMBIGUOUS_PLAN_DATE");
  await run("DELETE FROM daily_plans");
  await run("UPDATE session_v2_days SET data = ? WHERE kind = 'plan'", ["{}"]);
  expect((await get().expect(409)).body.code).toBe("SESSION_V2_INVALID");
});

test("does not include v2 actuals or assert missing links for historical references", async () => {
  await run("CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
  const plan = { version: "DAY_PLAN v2", date: "2026-03-14", status: "planned",
    sessions: [{ session_id: "p", sport: "strength", exercises: [] }] };
  const day = { version: "DAILY_ACTUALS v2", date: "2026-03-14", sessions: [
    { session_id: "a", sport: "strength", planned_session_id: "p", sets: [] },
  ] };
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "plan", plan.date, JSON.stringify(plan), 1]);
  await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "actual", day.date, JSON.stringify(day), 2]);
  const response = await request(app).get("/api/training/coaching-context").set("X-Test-User", "a")
    .query({ date: "2026-03-14", history_days: 28, planning_days: 7, timezone: "Europe/Berlin" }).expect(200);
  expect(response.body.planning.actual_sessions_v2).toBeNull();
  expect(response.body.planning.recent_comparison[0].sessions[0].linked_actuals).toBeNull();
  expect(response.body.planning.mixed_training_summary).toBeNull();
});

test("refuses duplicate v2 identities across days rather than inferring links or counting twice", async () => {
  await run("CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
  for (const date of ["2026-03-14", "2026-03-15"]) {
    const day = { version: "DAILY_ACTUALS v2", date, sessions: [
      { session_id: "same", sport: "cycling", sets: [] },
    ] };
    await run("INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)", ["a", "actual", date, JSON.stringify(day), 1]);
  }
  expect((await get().expect(409)).body.code).toBe("SESSION_V2_AMBIGUOUS_IDENTITY");
});

test("initializes health storage before building an authorized context", async () => {
  const response = await get().set("X-Health-Read", "1").timeout({ deadline: 2000 }).expect(200);
  expect(response.body).not.toHaveProperty("health");
  expect(await all("SELECT name FROM sqlite_master WHERE name = 'health_provider_states'"))
    .toHaveLength(1);
});

test("adds derived health only to authorized coaching responses", async () => {
  await initializeHealth(db);
  await run(`
    INSERT INTO health_provider_states (
      user_id, provider, upload_enabled, coaching_share_enabled, sync_epoch
    ) VALUES ('a', 'apple_health', 1, 1, 'synthetic-epoch')
  `);
  await run(`
    INSERT INTO health_observations (
      user_id, provider, external_id, metric, start_at, end_at, timezone,
      value, unit, category, source_name, source_bundle_identifier, source_version, imported_at
    ) VALUES ('a', 'apple_health', 'synthetic-hrv', 'hrv_sdnn',
      '2026-03-15T05:30:00Z', '2026-03-15T05:30:00Z', 'Europe/Berlin',
      48, 'ms', NULL, 'Synthetic Watch', 'synthetic.watch', NULL, '2026-03-15T08:00:00Z')
  `);
  const authorized = await request(app).get("/api/training/coaching-context")
    .set("X-Test-User", "a").set("X-Health-Read", "1")
    .query({ date: "2026-03-15", history_days: "28", planning_days: "7", timezone: "Europe/Berlin" })
    .expect(200);
  expect(authorized.body.health).toMatchObject({ sharing_enabled: true });
  expect(JSON.stringify(authorized.body.health)).not.toContain("synthetic-hrv");

  await request(app).get("/api/training/coaching-context")
    .set("X-Test-User", "a")
    .query({ date: "2026-03-15", history_days: "28", planning_days: "7", timezone: "Europe/Berlin" })
    .expect(200)
    .expect(({ body }) => expect(body).not.toHaveProperty("health"));

  await run("UPDATE health_provider_states SET coaching_share_enabled = 0 WHERE user_id = 'a'");
  await request(app).get("/api/training/coaching-context")
    .set("X-Test-User", "a").set("X-Health-Read", "1")
    .query({ date: "2026-03-15", history_days: "28", planning_days: "7", timezone: "Europe/Berlin" })
    .expect(200)
    .expect(({ body }) => expect(body).not.toHaveProperty("health"));
});

test("returns isolated context without training writes and never reads future actuals", async () => {
  await run("CREATE TABLE user_settings(user_id TEXT PRIMARY KEY, plan_id TEXT)");
  await run("CREATE TABLE masterplan_versions(user_id TEXT, plan_id TEXT, version INTEGER, created_at TEXT, snapshot TEXT)");
  await run("CREATE TABLE planner_ftp(user_id TEXT, reference_ftp REAL, working_ftp REAL, updated_at TEXT)");
  await run("CREATE TABLE daily_plans(user_id TEXT, date TEXT, data TEXT, revision INTEGER)");
  await run("CREATE TABLE measurements(id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, weight_kg REAL)");
  const plan = { id: "hybrid", label: "Hybrid", data: {
    goals: { long_term_weight_goal_kg: 75, performance: { bike: { ftp_target_W: 260 } } },
    training: { macrocycle: [{ name: "Base", start_date: "2026-03-01", end_date: "2026-03-31", focus: ["endurance"] }],
      weekly_template_default: { sunday: { type: "Ride", session: "Easy" } } },
  } };
  await run("INSERT INTO user_settings VALUES('a','hybrid')");
  await run("INSERT INTO masterplan_versions VALUES(?,?,?,?,?)", ["a", "hybrid", 2, "2026-03-01", JSON.stringify(plan)]);
  await run("INSERT INTO planner_ftp VALUES('a',250,225,'2026-03-01')");
  await run("INSERT INTO daily_plans VALUES(?,?,?,?)", ["a", "2026-03-15", JSON.stringify({
    date: "2026-03-15", status: "planned", gym: { planned: false },
    ride: { planned: true, type: "Z2", targets: { duration_min: 60 } },
  }), 3]);
  await actual("a", "2026-03-15", { sleep_h: 7, morning_check: { energy: "tired" } });
  await actual("a", "2026-03-14", { gym: { done: true, session_type: "Upper",
    sets: [{ exercise: "Row", reps: 8, load: 60, RIR: 2 }, { exercise: "Row", reps: "", load: "" }] } });
  await actual("a", "2026-03-07", { gym: { done: true, session_type: "Upper",
    sets: [{ exercise: "Row", reps: 7, load: 60 }] } });
  await actual("a", "2026-03-13", { sleep_h: 3 });
  await actual("a", "2026-03-13", { sleep_h: 9 });
  await actual("a", "2026-03-16", { morning_weight_kg: 200 });
  await actual("b", "2026-03-15", { sleep_h: 2 });
  await run("INSERT INTO measurements(user_id,date,weight_kg) VALUES('a','2026-03-14',76),('a','2026-03-16',150),('b','2026-03-15',10)");
  const before = (await all("SELECT total_changes() AS count"))[0].count;
  const response = await get().expect(200);
  expect(response.body.strategy).toMatchObject({ plan_id: "hybrid", revision: 2,
    phase: { name: "Base", progress: { elapsed_days: 15 } }, targets: { ftp_w: 260, weight_kg: 75 } });
  expect(response.body.readiness).toMatchObject({ sleep_h: { value: 7, date: "2026-03-15" },
    energy: { value: "tired" }, soreness: null,
    weight_kg: { value: 76, date: "2026-03-14", source: "measurements" } });
  expect(response.body.strength.recent_sessions[0]).toMatchObject({ date: "2026-03-14",
    completed_sets: 1, working_sets: null, incomplete_sets: 1,
    previous_comparable: { date: "2026-03-07", days_between: 7 },
    progression: [{ exercise: "Row", reps_delta: 1, load_delta_kg: 0 }] });
  expect(response.body.planning.today).toMatchObject({ revision: 3, ride: { planned: true } });
  expect(response.body.data_quality.duplicate_dates).toEqual([{ date: "2026-03-13", count: 2 }]);
  expect((await all("SELECT total_changes() AS count"))[0].count).toBe(before);
  const other = await get("b").expect(200);
  expect(other.body.readiness.sleep_h.value).toBe(2);
  expect(other.body.strategy.plan_id).not.toBe("hybrid");
});

test("reports no active phase when the stored macrocycle has expired", async () => {
  await run("CREATE TABLE user_settings(user_id TEXT PRIMARY KEY, plan_id TEXT)");
  await run("CREATE TABLE masterplan_versions(user_id TEXT, plan_id TEXT, version INTEGER, created_at TEXT, snapshot TEXT)");
  await run("INSERT INTO user_settings VALUES('a','expired')");
  await run("INSERT INTO masterplan_versions VALUES(?,?,?,?,?)", ["a", "expired", 2, "2026-01-01",
    JSON.stringify({ id: "expired", data: { goals: {}, training: {
      macrocycle: [{ name: "Old", start_date: "2026-01-01", end_date: "2026-02-01" }],
    } } })]);
  const response = await get().expect(200);
  expect(response.body.strategy.phase).toBeNull();
  expect(response.body.strategy.plan_id).toBe("expired");
  expect(response.body.strategy.text).toBeNull();
});

test("excludes unversioned actuals and measurements for historical dates using the requested timezone", async () => {
  await run("CREATE TABLE measurements(id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, weight_kg REAL)");
  await actual("a", "2026-03-15", { sleep_h: 8, gym: { done: true, sets: [{ reps: 8, load: 60 }] } });
  await run("INSERT INTO measurements(user_id,date,weight_kg) VALUES('a','2026-03-15',76)");
  const boundaryApp = express();
  boundaryApp.use(createRouter(db, () => new Date("2026-03-16T00:30:00Z")));
  const read = (timezone) => request(boundaryApp).get("/api/training/coaching-context")
    .set("X-Test-User", "a").query({ date: "2026-03-15", history_days: 28, planning_days: 7, timezone });
  const today = await read("America/Los_Angeles").expect(200);
  expect(today.body.readiness.sleep_h.value).toBe(8);
  const historical = await read("Europe/Berlin").expect(200);
  expect(historical.body.readiness).toMatchObject({ sleep_h: null, weight_kg: null, recent_weights: null });
  expect(historical.body.strength).toMatchObject({ recent_sessions: null, weekly: null });
  expect(historical.body.cycling.manual_observations).toBeNull();
  expect(historical.body.data_quality).toMatchObject({
    actuals_excluded_for_historical_reference: true, history_records: null, usable_records: null, duplicate_dates: null,
  });
  await read("Not/A_Timezone").expect(400);
});

test("uses a neutral template without creating settings, FTP or a snapshot", async () => {
  const before = await all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  const response = await get().expect(200);
  expect(response.body.strategy).toMatchObject({ plan_id: "hybrid_gym-and-bike",
    revision: null, template: true, phase: null, targets: { ftp_w: null } });
  expect(response.body.readiness.soreness).toBeNull();
  expect(response.body.cycling.planner_ftp).toEqual({ reference_ftp: null, working_ftp: null, updated_at: null });
  expect(await all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")).toEqual(before);
});

test("reports invalid legacy observations without treating them as valid measurements", async () => {
  await actual("a", "2026-03-15", { sleep_h: -2, ride: { RPE: 11, duration_min: -1 } });
  await actual("a", "2026-03-14", { sleep_h: 7 });
  const response = await get().expect(200);
  expect(response.body.readiness.sleep_h).toMatchObject({ date: "2026-03-14", value: 7 });
  expect(response.body.cycling.manual_observations[0]).toMatchObject({ rpe: null, duration_min: null });
  expect(response.body.data_quality.invalid_observations.map((item) => item.field))
    .toEqual(["sleep_h", "ride.duration_min", "ride.RPE"]);
});

test("rejects invalid dates and unbounded ranges", async () => {
  await request(app).get("/api/training/coaching-context").set("X-Test-User", "a")
    .query({ date: "2026-02-30", history_days: 28, planning_days: 7 }).expect(400);
  await request(app).get("/api/training/coaching-context").set("X-Test-User", "a")
    .query({ date: "2026-03-15", history_days: 91, planning_days: 7 }).expect(400);
  await request(app).get("/api/training/coaching-context").expect(401);
});

test("rejects future references using the requested timezone", async () => {
  await actual("a", "2026-03-16", { morning_weight_kg: 80, ride: { done: true } });
  const boundaryApp = express();
  boundaryApp.use(createRouter(db, () => new Date("2026-03-16T00:30:00Z")));
  const read = (timezone) => request(boundaryApp).get("/api/training/coaching-context")
    .set("X-Test-User", "a").query({ date: "2026-03-16", history_days: 28, planning_days: 7, timezone });
  await read("America/Los_Angeles").expect(400);
  const today = await read("Europe/Berlin").expect(200);
  expect(today.body.readiness.weight_kg.value).toBe(80);
  expect(today.body.cycling.manual_observations[0].done).toBe(true);
});

test("marks unnamed sets as incomplete and counts each ambiguous date once", async () => {
  await actual("a", "2026-03-14", { gym: { done: true, sets: [{ reps: 8, load: 60 }] } });
  const unnamed = await get().expect(200);
  expect(unnamed.body.strength.weekly[0]).toMatchObject({
    completed_sets: 1, incomplete_sessions: 1, exercises: {}, exercise_counts_complete: false,
  });
  await actual("a", "2026-03-13", {});
  await run("INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)", ["a", "2026-03-13", "{"]);
  const response = await get().expect(200);
  expect(response.body.strength.weekly[0]).toMatchObject({
    completed_sets: 1, incomplete_sessions: 1, exercises: {},
    excluded_ambiguous_dates: 1, exercise_counts_complete: false,
  });
});

test("omits progression when either comparable session has truncated sets", async () => {
  const sets = (count, finalReps) => Array.from({ length: count }, (_, index) =>
    ({ exercise: "Row", reps: index === count - 1 ? finalReps : 8, load: 60 }));
  await actual("a", "2026-03-15", { gym: { done: true, session_type: "Upper", sets: sets(51, 10) } });
  await actual("a", "2026-03-14", { gym: { done: true, session_type: "Upper", sets: sets(1, 8) } });
  await actual("a", "2026-03-13", { gym: { done: true, session_type: "Upper", sets: sets(51, 10) } });
  const response = await get().expect(200);
  expect(response.body.strength.recent_sessions.map((session) => session.progression)).toEqual([[], [], []]);
  expect(response.body.strength.recent_sessions[0]).toMatchObject({ completed_sets: 51, sets_truncated: true });
});

test("keeps personal exercise histories separate and does not compare shared definitions alone", async () => {
  const sets = (a, b) => [
    { exercise: "Row", exercise_id: "cable-row", personal_exercise_id: "machine-a", reps: a, load: 50 },
    { exercise: "Row", exercise_id: "cable-row", personal_exercise_id: "machine-b", reps: b, load: 100 },
    { exercise: "Press", exercise_id: "leg-press", reps: 8, load: 120 },
  ];
  await actual("a", "2026-03-15", { gym: { done: true, session_type: "Gym", sets: sets(9, 10) } });
  await actual("a", "2026-03-14", { gym: { done: true, session_type: "Gym", sets: sets(8, 8) } });
  const response = await get().expect(200);
  expect(response.body.strength.recent_sessions[0].progression).toEqual([
    expect.objectContaining({ exercise: "Row", personal_exercise_id: "machine-a", reps_delta: 1 }),
    expect.objectContaining({ exercise: "Row", personal_exercise_id: "machine-b", reps_delta: 2 }),
  ]);
  expect(response.body.strength.weekly[0]).toMatchObject({
    exercises: { Press: 2 }, exercise_counts_complete: false,
  });
});

test("includes edited template goals, milestone targets and bounded strategy text", async () => {
  await run("CREATE TABLE user_settings(user_id TEXT PRIMARY KEY, plan_id TEXT)");
  await run("CREATE TABLE masterplan_versions(user_id TEXT, plan_id TEXT, version INTEGER, created_at TEXT, snapshot TEXT)");
  const plan = { id: "starter", data: {
    meta: { template: true }, strategy: "x".repeat(501), constraints: { days: 3 },
    goals: { long_term_weight_goal_kg: 75, milestones: [
      { date: "2026-04-01", label: "Goal", targets: { weight_kg: 75, waist_cm: [70, 80] } },
    ], performance: { bike: { ftp_target_W: 260 }, competitions: [{ date: "2026-05-01", name: "Race" }] } },
    training: { macrocycle: [] },
  } };
  await run("INSERT INTO user_settings VALUES('a','starter')");
  await run("INSERT INTO masterplan_versions VALUES(?,?,?,?,?)", ["a", "starter", 1, "2026-03-01", JSON.stringify(plan)]);
  const starter = await get().expect(200);
  expect(starter.body.strategy.targets.ftp_w).toBeNull();
  await run("INSERT INTO masterplan_versions VALUES(?,?,?,?,?)", ["a", "starter", 2, "2026-03-02", JSON.stringify(plan)]);
  const response = await get().expect(200);
  expect(response.body.strategy).toMatchObject({
    template: true, text: "x".repeat(500), targets: { ftp_w: 260, weight_kg: 75 },
    constraints: { days: 3 }, milestones: [{ label: "Goal", targets: { weight_kg: 75, waist_cm: [70, 80] } }],
    competitions: [{ label: "Race" }],
  });
});

test("keeps numeric and text stress and excludes placeholder rides before limiting", async () => {
  for (let day = 15; day >= 5; day--) {
    await actual("a", `2026-03-${String(day).padStart(2, "0")}`, {
      ...(day === 15 ? { stress: 0 } : {}),
      ride: { done: false, duration_min: 0, NP_W: 0, avg_HR: 0, RPE: 0, HF_drift_pct: 0 },
    });
  }
  await actual("a", "2026-03-04", { stress: "high", ride: { done: true, duration_min: 60 } });
  const response = await get().expect(200);
  expect(response.body.readiness.stress).toMatchObject({ value: 0, date: "2026-03-15" });
  expect(response.body.cycling.manual_observations).toHaveLength(1);
  expect(response.body.cycling.manual_observations[0]).toMatchObject({ date: "2026-03-04", duration_min: 60 });
  expect(response.body.data_quality.manual_observations_truncated).toBe(false);
  await run("UPDATE actuals SET data = ? WHERE date = ?", [JSON.stringify({ stress: "high" }), "2026-03-15"]);
  expect((await get().expect(200)).body.readiness.stress.value).toBe("high");
  await run("UPDATE actuals SET data = ? WHERE date >= ? AND date <= ?",
    [JSON.stringify({ ride: { done: true } }), "2026-03-05", "2026-03-14"]);
  const truncated = await get().expect(200);
  expect(truncated.body.cycling.manual_observations).toHaveLength(10);
  expect(truncated.body.data_quality.manual_observations_truncated).toBe(true);
});

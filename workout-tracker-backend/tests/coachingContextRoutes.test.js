const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => req.get("X-Test-User")
    ? { userId: req.get("X-Test-User") }
    : (res.sendStatus(401), null),
}));
const createRouter = require("../routes/coachingContextRoutes");

let db, app, run, all;
beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  run = promisify(db.run.bind(db));
  all = promisify(db.all.bind(db));
  await run("CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
  app = express();
  app.use(createRouter(db, () => new Date("2026-03-15T12:00:00Z")));
});
afterEach(async () => promisify(db.close.bind(db))());
const get = (user = "a") => request(app).get("/api/training/coaching-context")
  .query({ date: "2026-03-15", history_days: "28", planning_days: "7" }).set("X-Test-User", user);
const actual = (user, date, data) => run("INSERT INTO actuals(user_id,date,data) VALUES(?,?,?)",
  [user, date, JSON.stringify({ date, ...data })]);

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

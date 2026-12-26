const sqlite3 = require("sqlite3");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const store = require("../services/sessionV2Store");
const { all, run } = require("../services/dailyPlanStore");
const legacyPlans = require("../services/dailyPlanStore");
const { importActuals } = require("../services/importActuals");
const { withLegacySnapshot } = require("../services/legacyCompatibility");
const { reserveLegacyEventWrite, settleLegacyEventWrite } = require("../services/sessionExternalGuard");

let db;
const plan = { version: "DAY_PLAN v2", date: "2026-12-25", status: "planned",
  sessions: [{ session_id: "planned", sport: "strength", exercises: [] }] };
const actual = { version: "DAILY_ACTUALS v2", date: plan.date, sessions: [{
  session_id: "actual", sport: "strength", planned_session_id: "planned", sets: [],
  provider_activity: { provider: "intervals", account_id: "account", external_id: "event" },
}] };

beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  await run(db, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
  await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
  await store.initialize(db);
});
afterEach(() => new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve())));

test("keeps plan and actual sessions distinct and user-scoped", async () => {
  await store.save(db, "one", "plan", plan, 0);
  expect(await store.save(db, "one", "actual", actual, 0)).toEqual({ day: actual, revision: 2 });
  expect(await store.get(db, "two", "plan", plan.date)).toEqual({ day: null, revision: 0 });
  await expect(store.save(db, "two", "actual", actual, 0)).rejects.toMatchObject({ status: 400 });
  expect((await store.get(db, "one", "actual", plan.date)).day.sessions[0].planned_session_id).toBe("planned");
});

test("rejects stale concurrent edits and preserves a linked planned identity", async () => {
  await store.save(db, "one", "plan", plan, 0);
  await store.save(db, "one", "actual", actual, 0);
  await expect(store.save(db, "one", "plan", { ...plan, sessions: [] }, 1))
    .rejects.toMatchObject({ status: 409 });
  const updates = await Promise.allSettled(["first", "second"].map((notes) =>
    store.save(db, "one", "plan", { ...plan, notes }, 1)));
  expect(updates.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(updates.filter((result) => result.status === "rejected")[0].reason.status).toBe(409);
  expect((await store.get(db, "one", "plan", plan.date)).revision).toBe(3);
});

test("does not overwrite incompatible stored v2 fields", async () => {
  const saved = await store.save(db, "one", "plan", plan, 0);
  const stored = { ...plan, custom_future_field: { keep: true } };
  await run(db, "UPDATE session_v2_days SET data = ? WHERE user_id = ? AND kind = 'plan' AND date = ?",
    [JSON.stringify(stored), "one", plan.date]);
  await expect(store.save(db, "one", "plan", plan, saved.revision)).rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "plan", plan.date)).day).toEqual(stored);
});

test("rejects omission of existing open fields while allowing explicit clears", async () => {
  const day = { ...actual, sessions: [{ session_id: "actual", sport: "ride",
    sets: [], measured: { vendor: { cadence: 90, detail: "sensor" } } }],
  observations: { custom: { comment: "original", scale: 3 } }, supplements: { custom: true } };
  const saved = await store.save(db, "one", "actual", day, 0);
  const missingNested = structuredClone(day);
  delete missingNested.observations.custom.comment;
  await expect(store.save(db, "one", "actual", missingNested, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  const missingMeasurement = structuredClone(day);
  delete missingMeasurement.sessions[0].measured;
  await expect(store.save(db, "one", "actual", missingMeasurement, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  const missingGroup = structuredClone(day);
  delete missingGroup.supplements;
  await expect(store.save(db, "one", "actual", missingGroup, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "actual", day.date)).day).toEqual(day);

  const cleared = structuredClone(day);
  cleared.observations.custom.comment = null;
  cleared.sessions[0].measured = null;
  cleared.supplements = null;
  expect((await store.save(db, "one", "actual", cleared, saved.revision)).day).toEqual(cleared);
});

test("preserves open plan fields on replacement", async () => {
  const day = { ...plan, nutrition: { custom: { target: 3 } } };
  const saved = await store.save(db, "one", "plan", day, 0);
  await expect(store.save(db, "one", "plan", { ...day, nutrition: { custom: {} } }, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "plan", day.date)).day).toEqual(day);
});

test("protects provider identity across days without merging users or accounts", async () => {
  await store.save(db, "one", "plan", plan, 0);
  await store.save(db, "one", "actual", actual, 0);
  const later = { ...actual, date: "2026-12-26", sessions: [{ ...actual.sessions[0], session_id: "another" }] };
  await expect(store.save(db, "one", "actual", later, 0)).rejects.toMatchObject({ status: 409 });
  await store.save(db, "two", "plan", plan, 0);
  await expect(store.save(db, "two", "actual", later, 0)).resolves.toMatchObject({ day: later });
  const otherAccount = structuredClone(later);
  otherAccount.sessions[0].provider_activity.account_id = "other-account";
  await expect(store.save(db, "one", "actual", otherAccount, 0)).resolves.toMatchObject({ day: otherAccount });
  const removedProvider = structuredClone(actual);
  delete removedProvider.sessions[0].provider_activity;
  await expect(store.save(db, "one", "actual", removedProvider, 2)).rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "actual", actual.date)).day).toEqual(actual);
});

test("keeps actual session and set IDs unique within one user", async () => {
  const first = { ...actual, sessions: [{ session_id: "one", sport: "strength",
    sets: [{ set_id: "set", recorded_name: null }] }] };
  await store.save(db, "one", "actual", first, 0);
  const later = { ...first, date: "2026-12-26" };
  await expect(store.save(db, "one", "actual", later, 0)).rejects.toMatchObject({ status: 409 });
  later.sessions = [{ ...later.sessions[0], session_id: "two" }];
  await expect(store.save(db, "one", "actual", later, 0)).rejects.toMatchObject({ status: 409 });
  await expect(store.save(db, "two", "actual", later, 0)).resolves.toMatchObject({ day: later });
});

test("validates exercise and masterplan references within the owning user", async () => {
  await run(db, "CREATE TABLE personal_exercises (user_id TEXT NOT NULL, id TEXT NOT NULL)");
  await run(db, "CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, plan_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL)");
  await run(db, "INSERT INTO personal_exercises VALUES (?, ?)", ["two", "personal"]);
  await run(db, "INSERT INTO masterplan_versions VALUES (?, ?, ?, ?)",
    ["two", "strategy", 1, JSON.stringify({ data: { training: { macrocycle: [{ phase_id: "base" }] } } })]);
  const withReferences = structuredClone(plan);
  withReferences.strategy_ref = { plan_id: "strategy", revision: 1, phase_id: "base" };
  withReferences.sessions[0].exercises.push({
    recorded_name: "Presse", personal_exercise_id: "personal", exercise_id: "leg-press", sets: [],
  });
  await expect(store.save(db, "one", "plan", withReferences, 0)).rejects.toMatchObject({ status: 400 });
  await expect(store.save(db, "two", "plan", withReferences, 0)).resolves.toMatchObject({ day: withReferences });
  const invalidVariant = structuredClone(withReferences);
  invalidVariant.sessions[0].exercises[0].variant_id = "unknown";
  await expect(store.save(db, "two", "plan", invalidVariant, 1)).rejects.toMatchObject({ status: 400 });
  const invalidPhase = structuredClone(withReferences);
  invalidPhase.strategy_ref.phase_id = "missing";
  await expect(store.save(db, "two", "plan", invalidPhase, 1)).rejects.toMatchObject({ status: 400 });
});

test.each([
  ["plan", "daily_plans", plan],
  ["actual", "actuals", { ...actual, sessions: [] }],
])("prevents legacy and v2 %s writes from overlapping", async (kind, table, day) => {
  await run(db, `INSERT INTO ${table} (user_id, date, data) VALUES (?, ?, ?)`, ["one", day.date, "{}"]);
  await expect(store.save(db, "one", kind, day, 0)).rejects.toMatchObject({
    status: 409, message: "This day is stored in v1 and cannot be accessed as v2.",
  });
  await store.save(db, "two", kind, day, 0);
  await expect(run(db, `INSERT INTO ${table} (user_id, date, data) VALUES (?, ?, ?)`, ["two", day.date, "{}"]))
    .rejects.toThrow("SESSION_V2_UPGRADE_REQUIRED");
  await expect(run(db, `UPDATE ${table} SET user_id = ? WHERE user_id = ?`, ["two", "one"]))
    .rejects.toThrow("SESSION_V2_UPGRADE_REQUIRED");
  await expect(run(db, `INSERT INTO session_v2_days VALUES (?, ?, ?, ?, ?)`,
    ["one", kind, day.date, "{}", 99])).rejects.toThrow("SESSION_V2_LEGACY_CONFLICT");
});

test("serializes competing writes and imports across SQLite connections", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "metriccore-v2-"));
  const file = path.join(dir, "test.sqlite");
  const first = new sqlite3.Database(file);
  const second = new sqlite3.Database(file);
  second.configure("busyTimeout", 5000);
  try {
    await run(first, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(first, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await legacyPlans.transaction(first, require("../services/sessionCutover").initializePolicy);
    await store.initialize(first);
    await run(first, "INSERT INTO daily_plans (user_id, date, data) VALUES (?, ?, ?)",
      ["legacy-fixture", "2026-01-01", "{}"]);
    const results = await Promise.allSettled([
      store.save(first, "one", "plan", plan, 0),
      run(second, "INSERT INTO daily_plans (user_id, date, data) VALUES (?, ?, ?)", ["one", plan.date, "{}"]),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const session = { ...actual.sessions[0], planned_session_id: null };
    const imports = await Promise.all([
      store.importActivity(first, "one", actual.date, session),
      store.importActivity(second, "one", actual.date, session),
    ]);
    expect(imports.map((result) => result.imported).sort()).toEqual([false, true]);
    expect((await store.get(first, "one", "actual", actual.date)).day.sessions).toHaveLength(1);
    let release, begin;
    const gate = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { begin = resolve; });
    const read = withLegacySnapshot(first, "snapshot", ["actual"], actual.date, actual.date, async (conn) => {
      begin();
      await gate;
      return all(conn, "SELECT date FROM actuals WHERE user_id = ?", ["snapshot"]);
    });
    await started;
    const write = store.save(second, "snapshot", "actual", { ...actual, sessions: [] }, 0);
    release();
    expect(await read).toEqual([]);
    await write;
    await expect(withLegacySnapshot(first, "snapshot", ["actual"], actual.date, actual.date, async () => []))
      .rejects.toMatchObject({ status: 409, code: "SESSION_V2_UPGRADE_REQUIRED" });
  } finally {
    await Promise.all([first, second].map((connection) => new Promise((resolve, reject) =>
      connection.close((error) => error ? reject(error) : resolve()))));
    await fs.unlink(file);
    await fs.rmdir(dir);
  }
});

test("imports a provider activity once and rejects conflicting retries", async () => {
  const session = { ...actual.sessions[0], planned_session_id: null };
  const first = await store.importActivity(db, "one", actual.date, session);
  expect(first).toMatchObject({ imported: true, revision: 1 });
  const edited = { ...first.day, notes: "kept" };
  await store.save(db, "one", "actual", edited, first.revision);
  const reordered = { sets: [], provider_activity: session.provider_activity, planned_session_id: null,
    sport: session.sport, session_id: session.session_id };
  const retry = await store.importActivity(db, "one", actual.date, reordered);
  expect(retry).toMatchObject({ imported: false, day: edited, revision: 2 });
  await expect(store.importActivity(db, "one", actual.date, { ...session, notes: "changed" }))
    .rejects.toMatchObject({ status: 409 });
  await expect(store.importActivity(db, "one", "2026-12-26", session))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "actual", actual.date)).day.sessions).toHaveLength(1);
  await expect(store.importActivity(db, "two", actual.date, session)).resolves.toMatchObject({ imported: true });
});

test("rolls back a rejected import so it can be retried after fixing its link", async () => {
  await expect(store.importActivity(db, "one", actual.date, actual.sessions[0]))
    .rejects.toMatchObject({ status: 400 });
  expect(await store.get(db, "one", "actual", actual.date)).toEqual({ day: null, revision: 0 });
  await store.save(db, "one", "plan", plan, 0);
  await expect(store.importActivity(db, "one", actual.date, actual.sessions[0]))
    .resolves.toMatchObject({ imported: true });
});

test("does not import an activity already explicitly linked to another session", async () => {
  const day = { ...actual, sessions: [{ ...actual.sessions[0], planned_session_id: null }] };
  await store.save(db, "one", "actual", day, 0);
  await expect(store.importActivity(db, "one", day.date, day.sessions[0]))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "actual", day.date)).day).toEqual(day);
});

test("does not link one Intervals event to multiple planned sessions", async () => {
  await run(db, "CREATE TABLE planner_workouts (user_id TEXT, workout_id TEXT)");
  await run(db, "CREATE TABLE planner_scheduled_workouts (user_id TEXT, uid TEXT, date TEXT, workout_id TEXT, event_id INTEGER)");
  for (const user of ["one", "two"]) {
    await run(db, "INSERT INTO planner_workouts VALUES (?, ?)", [user, "workout"]);
    await run(db, "INSERT INTO planner_scheduled_workouts VALUES (?, ?, ?, ?, ?)", [user, "uid", plan.date, "workout", 7]);
  }
  await run(db, "INSERT INTO planner_scheduled_workouts VALUES (?, ?, ?, ?, ?)", ["one", "other-uid", plan.date, "workout", 7]);
  const day = { ...plan, sessions: [
    { session_id: "ride-one", sport: "cycling", exercises: [] },
    { session_id: "ride-two", sport: "cycling", exercises: [] },
  ] };
  const first = await store.save(db, "one", "plan", day, 0);
  const link = { workout_id: "workout", provider: "intervals", uid: "uid", event_id: 7 };
  const linked = await store.setWorkoutLink(db, "one", day.date, "ride-one", link, first.revision);
  await expect(store.setWorkoutLink(db, "one", day.date, "ride-two", link, linked.revision))
    .rejects.toMatchObject({ status: 409 });
  await expect(store.setWorkoutLink(db, "one", day.date, "ride-two", { ...link, uid: "other-uid" }, linked.revision))
    .rejects.toMatchObject({ status: 409 });
  const later = { ...day, date: "2026-12-26", sessions: [{ session_id: "ride-three", sport: "cycling", exercises: [] }] };
  const laterSaved = await store.save(db, "one", "plan", later, 0);
  await expect(store.setWorkoutLink(db, "one", later.date, "ride-three", link, laterSaved.revision))
    .rejects.toMatchObject({ status: 409 });
  const other = await store.save(db, "two", "plan", day, 0);
  await expect(store.setWorkoutLink(db, "two", day.date, "ride-two", link, other.revision))
    .resolves.toMatchObject({ day: { sessions: [{}, { workout_link: link }] } });
});

test("blocks links during unresolved legacy event writes and protects linked events", async () => {
  await run(db, "CREATE TABLE planner_workouts (user_id TEXT, workout_id TEXT)");
  await run(db, "CREATE TABLE planner_scheduled_workouts (user_id TEXT, uid TEXT, date TEXT, workout_id TEXT, event_id INTEGER)");
  await run(db, "INSERT INTO planner_workouts VALUES (?, ?)", ["one", "workout"]);
  await run(db, "INSERT INTO planner_scheduled_workouts VALUES (?, ?, ?, ?, ?)", ["one", "uid", plan.date, "workout", 7]);
  const saved = await store.save(db, "one", "plan", plan, 0);
  const link = { workout_id: "workout", provider: "intervals", uid: "uid", event_id: 7 };
  const operation = await reserveLegacyEventWrite(db, "one", "uid", "uid");
  await expect(store.setWorkoutLink(db, "one", plan.date, "planned", link, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  await settleLegacyEventWrite(db, "one", operation, false);
  await expect(reserveLegacyEventWrite(db, "one", "uid", "uid")).rejects.toMatchObject({ status: 409 });
  await expect(store.setWorkoutLink(db, "one", plan.date, "planned", link, saved.revision))
    .rejects.toMatchObject({ status: 409 });
  await settleLegacyEventWrite(db, "one", operation, true);
  await store.setWorkoutLink(db, "one", plan.date, "planned", link, saved.revision);
  await expect(reserveLegacyEventWrite(db, "one", "uid", "uid")).rejects.toMatchObject({ status: 409 });
  await expect(reserveLegacyEventWrite(db, "one", "event", "7")).rejects.toMatchObject({ status: 409 });
  const other = await reserveLegacyEventWrite(db, "two", "event", "7");
  await settleLegacyEventWrite(db, "two", other, true);
});

test("moves and swaps planned sessions without changing their explicit links", async () => {
  await run(db, "CREATE TABLE planner_workouts (user_id TEXT, workout_id TEXT)");
  await run(db, "CREATE TABLE planner_scheduled_workouts (user_id TEXT, uid TEXT, date TEXT, workout_id TEXT, event_id INTEGER)");
  await run(db, "INSERT INTO planner_workouts VALUES (?, ?)", ["one", "workout"]);
  await run(db, "INSERT INTO planner_scheduled_workouts VALUES (?, ?, ?, ?, ?)", ["one", "uid", plan.date, "workout", 7]);
  const withWorkout = structuredClone(plan);
  withWorkout.sessions[0].workout_link = { workout_id: "workout", provider: "intervals", uid: "uid", event_id: 7 };
  await expect(store.save(db, "one", "plan", withWorkout, 0)).rejects.toMatchObject({ status: 409 });
  const saved = await store.save(db, "one", "plan", plan, 0);
  const linked = await store.setWorkoutLink(db, "one", plan.date, "planned", withWorkout.sessions[0].workout_link, saved.revision);
  await expect(store.save(db, "one", "plan", plan, linked.revision)).rejects.toMatchObject({ status: 409 });
  await store.save(db, "one", "actual", actual, 0);
  const preview = await store.previewMove(db, "one", plan.date, "2026-12-26", linked.revision, 0, false);
  expect(preview.warning).toContain("not checked with the provider");
  await run(db, "UPDATE planner_scheduled_workouts SET event_id = 8 WHERE user_id = 'one' AND uid = 'uid'");
  await expect(store.movePlan(db, "one", plan.date, "2026-12-26", linked.revision, 0, false, preview.affectedLinks))
    .rejects.toMatchObject({ status: 409 });
  await run(db, "UPDATE planner_scheduled_workouts SET event_id = 7 WHERE user_id = 'one' AND uid = 'uid'");
  const moved = await store.movePlan(db, "one", plan.date, "2026-12-26", linked.revision, 0, false, preview.affectedLinks);
  expect(moved.day.sessions).toEqual(withWorkout.sessions);
  expect(moved.affectedLinks).toEqual([{ session_id: "planned", from: plan.date, to: "2026-12-26",
    workout_link: withWorkout.sessions[0].workout_link, scheduled_event: { date: plan.date, workout_id: "workout", event_id: 7 },
    linked_actuals: [{ date: plan.date, session_id: "actual" }] }]);
  expect((await store.get(db, "one", "actual", plan.date)).day).toEqual(actual);
  const other = { ...plan, sessions: [{ session_id: "other", sport: "cycling", exercises: [] }] };
  const otherSaved = await store.save(db, "one", "plan", other, 0);
  await expect(store.movePlan(db, "one", "2026-12-26", plan.date, moved.revision, 0, true, []))
    .rejects.toMatchObject({ status: 409 });
  const swapPreview = await store.previewMove(db, "one", "2026-12-26", plan.date, moved.revision, otherSaved.revision, true);
  const swapped = await store.movePlan(db, "one", "2026-12-26", plan.date, moved.revision, otherSaved.revision, true, swapPreview.affectedLinks);
  expect(swapped.day.sessions[0].session_id).toBe("planned");
  expect(swapped.swappedDay.sessions[0].session_id).toBe("other");
  await expect(store.save(db, "one", "plan", { ...swapped.day, sessions: [] }, swapped.revision))
    .rejects.toMatchObject({ status: 409 });
});

test("does not move a v2 plan onto a legacy day", async () => {
  await store.save(db, "one", "plan", plan, 0);
  await run(db, "INSERT INTO daily_plans (user_id, date, data) VALUES (?, ?, ?)", ["one", "2026-12-26", "{}"]);
  await expect(store.movePlan(db, "one", plan.date, "2026-12-26", 1, 0, false, []))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "plan", plan.date)).day).toEqual(plan);
});

test("validates workout ownership and rejects a stale move preview", async () => {
  await run(db, "CREATE TABLE planner_workouts (user_id TEXT, workout_id TEXT)");
  await run(db, "CREATE TABLE planner_scheduled_workouts (user_id TEXT, uid TEXT, date TEXT, workout_id TEXT, event_id INTEGER)");
  await run(db, "INSERT INTO planner_workouts VALUES (?, ?)", ["other", "workout"]);
  await store.save(db, "one", "plan", plan, 0);
  await expect(store.setWorkoutLink(db, "one", plan.date, "planned", { workout_id: "workout" }, 1))
    .rejects.toMatchObject({ status: 400 });
  const preview = await store.previewMove(db, "one", plan.date, "2026-12-26", 1, 0, false);
  await store.save(db, "one", "actual", actual, 0);
  await expect(store.movePlan(db, "one", plan.date, "2026-12-26", 1, 0, false, preview.affectedLinks))
    .rejects.toMatchObject({ status: 409 });
  expect((await store.get(db, "one", "plan", plan.date)).day).toEqual(plan);
});

test("legacy merge and replace imports cannot hide or overwrite v2 actuals", async () => {
  await store.save(db, "one", "actual", { ...actual, sessions: [] }, 0);
  const legacy = { date: "2026-12-24", data: "{}" };
  await run(db, "INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)", ["one", legacy.date, legacy.data]);
  await expect(importActuals(db, "one", "replace", [legacy])).rejects.toMatchObject({ status: 409 });
  await expect(importActuals(db, "one", "merge", [legacy, { date: actual.date, data: "{}" }]))
    .rejects.toMatchObject({ status: 409 });
  expect(await all(db, "SELECT date, data FROM actuals WHERE user_id = ?", ["one"])).toEqual([legacy]);
  await expect(importActuals(db, "two", "replace", [legacy], [])).resolves.toEqual({ inserted: 1, updated: 0 });
});

test("legacy plan writes and moves explicitly reject protected v2 dates", async () => {
  await store.save(db, "one", "plan", plan, 0);
  await expect(legacyPlans.save(db, "one", { date: plan.date })).rejects.toMatchObject({ status: 409 });
  await expect(legacyPlans.remove(db, "one", plan.date)).rejects.toMatchObject({ status: 409 });
  await expect(legacyPlans.move(db, "one", "2026-12-24", plan.date, 0, 0, false))
    .rejects.toMatchObject({ status: 409 });
  await expect(legacyPlans.remove(db, "two", plan.date, 0)).resolves.toBe(false);
});

test("protects versioned plans already stored in the legacy table", async () => {
  await legacyPlans.initialize(db);
  await run(db, "INSERT INTO daily_plans (user_id, date, data, revision) VALUES (?, ?, ?, ?)",
    ["one", plan.date, JSON.stringify(plan), 1]);
  await expect(withLegacySnapshot(db, "one", ["plan"], plan.date, plan.date, async () => []))
    .rejects.toMatchObject({ status: 409, code: "SESSION_V2_UPGRADE_REQUIRED" });
  await expect(legacyPlans.save(db, "one", { date: plan.date }, 1)).rejects.toMatchObject({ status: 409 });
  await expect(legacyPlans.remove(db, "one", plan.date, 1)).rejects.toMatchObject({ status: 409 });
  await expect(legacyPlans.move(db, "one", plan.date, "2026-12-26", 1, 0, false))
    .rejects.toMatchObject({ status: 409 });
  expect((await all(db, "SELECT data FROM daily_plans WHERE user_id = ?", ["one"]))[0].data).toBe(JSON.stringify(plan));
});

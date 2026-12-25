const express = require("express");
const sqlite3 = require("sqlite3");
const request = require("supertest");
const createRouter = require("../routes/dailyPlanRoutes");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    if (req.get("x-test-user")) return { userId: req.get("x-test-user") };
    res.sendStatus(401);
    return null;
  },
}));

const plan = {
  version: "DAY_PLAN v1",
  date: "2026-12-20",
  status: "planned",
  gym: {
    planned: true,
    start_time: "08:00",
    session_type: "A",
    targets: [
      { exercise: "Row", sets: "3x8", load: "40 kg", RIR: "2", tempo: "3010" },
    ],
  },
  ride: {
    planned: true,
    window: "10:00-11:00",
    type: "Z2",
    targets: {
      duration_min: 60,
      NP_W: 150,
      cadence_rpm: 90,
      HR_drift_max_pct: 5,
      RPE: 3,
    },
  },
  nutrition: {
    pre_gym: { desc: "Fruit", examples: ["Banana"] },
    lunch_hint: { canteen: "A", tips: ["Rice"] },
    day_targets: { protein_g: 160, carbs_g: 300, fat_g: 80, notes: "" },
  },
  supps: { creatine_5g: true, citrulline_malat: false, caffeine: false },
  plan_notes: "",
};
const path = "/api/daily-plans";
let db, api, revisions;
beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  await new Promise((resolve, reject) => db.exec(`CREATE TABLE session_installation_policy
    (id INTEGER PRIMARY KEY, default_format TEXT NOT NULL);
    INSERT INTO session_installation_policy VALUES (1, 'v1');`, (error) => error ? reject(error) : resolve()));
  revisions = new Map();
  api = request(express().use(express.json()).use(path, createRouter(db)));
  await api.get(path + "/" + plan.date).set("x-test-user", "one").expect(200);
});
afterEach(
  () =>
    new Promise((resolve, reject) =>
      db.close((err) => (err ? reject(err) : resolve())),
    ),
);
const put = (p) =>
  api
    .put(path + "/" + p.date)
    .set("x-test-user", "one")
    .set("If-Match", String(revisions.get(p.date) ?? 0))
    .send(p)
    .expect((response) => {
      if (response.status === 200) revisions.set(p.date, response.body.revision);
    });
const get = (suffix, user = "one") =>
  api.get(path + suffix).set("x-test-user", user);

test("atomically replaces a single user's plan without an actuals table", async () => {
  await api.get(path + "/" + plan.date).expect(401);
  await put(plan).expect(200).expect(({ body }) => expect(body).toMatchObject({ plan, revision: 1 }));
  const updated = { ...plan, status: "updated", plan_notes: "Later" };
  await put(updated).expect(200);
  await get("/" + plan.date).expect(200).expect(({ body }) => expect(body).toMatchObject({ plan: updated, revision: 2 }));
  await get("/" + plan.date, "two").expect(200, { plan: null, revision: 0 });
  await put({ ...plan, date: "2026-12-19" }).expect(200);
  await put({ ...plan, date: "2026-12-21" }).expect(200);
  const range = "?from=2026-12-19&to=2026-12-20";
  await get(range).expect(200).expect(({ body }) => {
    expect(body.items).toEqual([{ ...plan, date: "2026-12-19" }, updated]);
    expect(body.revisions).toEqual({ "2026-12-19": 3, "2026-12-20": 2 });
  });
  await get(range, "two").expect(200, { items: [], revisions: {} });
});

test("legacy plan reads and writes fail closed only for overlapping v2 days", async () => {
  const { run } = require("../services/dailyPlanStore");
  const v2 = require("../services/sessionV2Store");
  await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
  await v2.initialize(db);
  await v2.save(db, "one", "plan", {
    version: "DAY_PLAN v2", date: plan.date, status: "planned", sessions: [],
  }, 0);
  await get("/" + plan.date).expect(409);
  await get("?from=2026-12-19&to=2026-12-21").expect(409);
  await get("?from=2026-12-19&to=2026-12-19").expect(200);
  await get("/" + plan.date, "two").expect(200, { plan: null, revision: 0 });
  await put(plan).expect(409);
  await api.delete(path + "/" + plan.date).set("x-test-user", "one").set("If-Match", "0").expect(409);
});

test("reports the legacy write gate as maintenance instead of a successful save", async () => {
  const { run } = require("../services/dailyPlanStore");
  await run(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");
  await require("../services/sessionV2Store").initialize(db);
  await put(plan).expect(200);
  await run(db, "UPDATE session_v2_legacy_write_gate SET blocked = 1 WHERE id = 1");
  await put({ ...plan, plan_notes: "blocked" }).expect(503)
    .expect(({ body }) => expect(body.code).toBe("SESSION_V2_LEGACY_WRITES_BLOCKED"));
  await get("/" + plan.date).expect(200).expect(({ body }) => expect(body.plan).toEqual(plan));
});

test("rejects malformed, mismatched and out-of-range data", async () => {
  await put({ ...plan, user_id: "two" }).expect(400);
  await put({ ...plan, date: "2026-02-30" }).expect(400);
  await put({ ...plan, version: "DAY_PLAN v2" }).expect(400);
  await put({ ...plan, gym: { ...plan.gym, targets: [{}] } }).expect(400);
  await api
    .put(path + "/2026-12-21")
    .set("x-test-user", "one")
    .send(plan)
    .expect(400);
  await get("?from=2026-12-19&to=2026-12-18").expect(400);
  await get("?from=2026-01-01&to=2027-12-31").expect(400);
  await get("/" + plan.date).expect(200, { plan: null, revision: 0 });
});

test("validates new numeric targets and preserves unchanged legacy targets", async () => {
  for (const targets of [
    { ...plan.ride.targets, duration_min: -1 },
    { ...plan.ride.targets, NP_W: -1 },
    { ...plan.ride.targets, RPE: 11 },
  ]) await put({ ...plan, ride: { ...plan.ride, targets } }).expect(400);
  await put({ ...plan, nutrition: { ...plan.nutrition,
    day_targets: { ...plan.nutrition.day_targets, protein_g: -1 } } }).expect(400);
  const zero = { ...plan, ride: { ...plan.ride, targets: {
    ...plan.ride.targets, duration_min: 0, NP_W: 0, cadence_rpm: 0, RPE: 0,
  } } };
  await put(zero).expect(200);
  const legacy = { ...plan, ride: { ...plan.ride, targets: { ...plan.ride.targets, RPE: 15 } } };
  await new Promise((resolve, reject) => db.run(
    "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify(legacy), "one", plan.date], (error) => error ? reject(error) : resolve()));
  revisions.set(plan.date, (await get("/" + plan.date).expect(200)).body.revision);
  await put({ ...legacy, plan_notes: "kept" }).expect(200);
  await put({ ...legacy, ride: { ...legacy.ride, targets: { ...legacy.ride.targets, RPE: 16 } } }).expect(400);
  await get("/" + plan.date).expect(200).expect(({ body }) =>
    expect(body.plan).toMatchObject({ plan_notes: "kept", ride: { targets: { RPE: 15 } } }));
});

test("rejects a stale plan after legacy SQL changes and restores the original content", async () => {
  const saved = await put(plan).expect(200);
  const { run } = require("../services/dailyPlanStore");
  await run(db, "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify({ ...plan, plan_notes: "temporary" }), "one", plan.date]);
  await run(db, "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify(plan), "one", plan.date]);
  const current = await get("/" + plan.date).expect(200);
  expect(current.body.revision).toBeGreaterThan(saved.body.revision);
  await api.put(path + "/" + plan.date).set("x-test-user", "one")
    .set("If-Match", String(saved.body.revision)).send({ ...plan, plan_notes: "stale" }).expect(409);
});

test("retains unknown historical plan fields and refuses to guess array identities", async () => {
  await put(plan).expect(200);
  const legacy = { ...plan, custom: { original: true }, gym: { ...plan.gym,
    targets: [{ ...plan.gym.targets[0], vendor: { id: "keep" } }] } };
  const { run } = require("../services/dailyPlanStore");
  await run(db, "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify(legacy), "one", plan.date]);
  revisions.set(plan.date, (await get("/" + plan.date).expect(200)).body.revision);
  await put({ ...plan, plan_notes: "would omit extras" }).expect(409)
    .expect(({ body }) => expect(body.code).toBe("PLAN_UNKNOWN_FIELDS"));
  await put({ ...legacy, gym: { ...legacy.gym, targets: [{ ...legacy.gym.targets[0], load: "changed" }] } }).expect(409);
  await put({ ...legacy, plan_notes: "updated" }).expect(200);
  const saved = await get("/" + plan.date).expect(200);
  expect(saved.body.plan).toEqual({ ...legacy, plan_notes: "updated" });
});

test("applies explicit target operations atomically against the requested revision", async () => {
  await put(plan).expect(200);
  const first = { ...plan.gym.targets[0], vendor: { id: "original" } };
  const second = { ...plan.gym.targets[0], exercise: "Squat", vendor: { id: "second" } };
  const legacy = { ...plan, gym: { ...plan.gym, targets: [first, second] } };
  const { run } = require("../services/dailyPlanStore");
  await run(db, "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify(legacy), "one", plan.date]);
  const revision = (await get("/" + plan.date).expect(200)).body.revision;
  const operations = [
    { op: "update", index: 0, changes: { load: "50 kg" } },
    { op: "move", index: 0, to: 1 },
    { op: "remove", index: 0 },
    { op: "insert", index: 1, target: plan.gym.targets[0] },
  ];
  const updated = { ...legacy, gym: { ...legacy.gym, targets: [{ ...first, load: "50 kg" }, plan.gym.targets[0]] } };
  const send = (payload, ops, expected = revision) => api.put(path + "/" + plan.date)
    .set("x-test-user", "one").set("If-Match", String(expected)).send({ plan: payload, targetOperations: ops });
  await send({ ...updated, gym: { ...updated.gym, targets: [{ ...updated.gym.targets[0], vendor: { id: "changed" } }, updated.gym.targets[1]] } },
    operations).expect(400);
  await send(updated, [{ op: "update", index: 0, changes: { vendor: null } }]).expect(400);
  await send(updated, operations).expect(200);
  await send(updated, operations).expect(409)
    .expect(({ body }) => expect(body.code).toBe("PLAN_REVISION_CONFLICT"));
  await get("/" + plan.date).expect(200).expect(({ body }) => expect(body.plan).toEqual(updated));
});

test("rejects unambiguous combined set types but accepts separate targets", async () => {
  const target = plan.gym.targets[0];
  for (const combined of [
    { ...target, exercise: "Row (Top + Backoff)" },
    { ...target, exercise: "Beinpresse (Top + Backoffs)" },
    { ...target, exercise: "Beinpresse (Top + Back-offs)" },
    { ...target, sets: "1x6 Top, 2x6 Backoff" },
    { ...target, sets: "1x6-8 Top, 2x8 Backoff" },
    { ...target, sets: "1x6-8 + 2x8-10" },
  ]) {
    const invalid = { ...plan, gym: { ...plan.gym, targets: [combined] } };
    const response = await put(invalid).expect(400);
    expect(response.body.error).toBe("Each gym.targets entry must describe one set type. Split top and backoff sets or different set schemes into separate entries.");
  }
  const valid = { ...plan, gym: { ...plan.gym, targets: [
    { ...target, exercise: "Row Top", sets: "1x6-8" },
    { ...target, exercise: "Row Backoff", sets: "2x8-10" },
  ] } };
  await put(valid).expect(200);
  await get("/" + plan.date).expect(200).expect(({ body }) => expect(body.plan).toEqual(valid));

  for (const single of [
    { ...target, exercise: "Beinpresse Backoff", load: "10% unter Top-Set" },
    { ...target, exercise: "Beinpresse Back-off", sets: "1x6 Top" },
    { ...target, exercise: "Row", load: "Top + Backoff", RIR: "Top + Backoffs", tempo: "Top + Back-offs" },
  ]) {
    await put({ ...plan, gym: { ...plan.gym, targets: [single] } }).expect(200);
  }

  for (const sets of ["1x8 + 2x8", "1x8-10", "1x12 + 1x5 + 1x3 rest-pause"]) {
    const sameType = { ...plan, gym: { ...plan.gym, targets: [{ ...target, sets }] } };
    await put(sameType).expect(200);
  }
});

test("allows retaining a historical combined set scheme while editing other fields", async () => {
  await put(plan).expect(200);
  const legacy = { ...plan, gym: { ...plan.gym,
    targets: [{ ...plan.gym.targets[0], sets: "1x6 Top, 2x8 Backoff" }] } };
  const { run } = require("../services/dailyPlanStore");
  await run(db, "UPDATE daily_plans SET data = ? WHERE user_id = ? AND date = ?",
    [JSON.stringify(legacy), "one", plan.date]);
  revisions.set(plan.date, (await get("/" + plan.date).expect(200)).body.revision);
  await put({ ...legacy, plan_notes: "still editable" }).expect(200);
});

test("previously stored plans with combined sets remain readable", async () => {
  const legacy = { ...plan, gym: { ...plan.gym, targets: [
    { ...plan.gym.targets[0], sets: "1x6 Top + 2x8 Backoff" },
  ] } };
  await get("/" + plan.date).expect(200);
  await new Promise((resolve, reject) => db.run(
    "INSERT INTO daily_plans (user_id, date, data) VALUES (?, ?, ?)",
    ["one", legacy.date, JSON.stringify(legacy)],
    (err) => err ? reject(err) : resolve(),
  ));
  await get("/" + plan.date).expect(200, { plan: legacy, revision: 1 });
});

test("deletes only the authenticated user's dated plan", async () => {
  await put(plan).expect(200);
  await api.delete(path + "/" + plan.date).expect(401);
  await api.delete(path + "/2026-02-30").set("x-test-user", "one").expect(400);
  await api.delete(path + "/" + plan.date).set("x-test-user", "two").set("If-Match", "0").expect(404);
  await get("/" + plan.date).expect(200).expect(({ body }) => expect(body.plan).toEqual(plan));
  await api.delete(path + "/" + plan.date).set("x-test-user", "one")
    .set("If-Match", String(revisions.get(plan.date))).expect(200, { ok: true });
  await api.delete(path + "/" + plan.date).set("x-test-user", "one").set("If-Match", "0").expect(404);
});

test("enforces optimistic revisions, including after delete and recreation", async () => {
  const url = path + "/" + plan.date;
  await api.put(url).set("x-test-user", "one").send(plan).expect(428);
  const initial = await api.put(url).set("x-test-user", "one").set("If-Match", "0").send(plan).expect(200);
  await api.delete(url).set("x-test-user", "one").expect(428);
  const revision = initial.body.revision;
  await api.put(url).set("x-test-user", "one").set("If-Match", "0").send(plan).expect(409);
  await api.delete(url).set("x-test-user", "one").set("If-Match", String(revision + 1)).expect(409);
  await api.delete(url).set("x-test-user", "one").set("If-Match", String(revision)).expect(200);
  const recreated = await api.put(url).set("x-test-user", "one").set("If-Match", "0").send(plan).expect(200);
  expect(recreated.body.revision).toBeGreaterThan(revision);
  await api.put(url).set("x-test-user", "one").set("If-Match", String(revision)).send(plan).expect(409);
  await api.delete(url).set("x-test-user", "one").set("If-Match", String(revision)).expect(409);
  await api.put(url).set("x-test-user", "one").set("If-Match", "nope").send(plan).expect(400);
});

test("moves or swaps atomically with source and destination revisions", async () => {
  const destination = "2026-12-21";
  const source = await put(plan).expect(200);
  const otherPlan = { ...plan, date: destination, plan_notes: "destination" };
  const other = await put(otherPlan).expect(200);
  const endpoint = path + "/" + plan.date + "/move";
  const send = (swap, targetRevision, revision = source.body.revision) =>
    api.post(endpoint).set("x-test-user", "one").set("If-Match", String(revision))
      .send({ destination, targetRevision, swap });
  await send(false, other.body.revision).expect(409);
  await send(true, 0).expect(409);
  await send(true, other.body.revision, 0).expect(409);
  expect((await get("/" + plan.date)).body.plan).toEqual(plan);
  expect((await get("/" + destination)).body.plan).toEqual(otherPlan);
  const result = await send(true, other.body.revision).expect(200);
  expect(result.body.plan).toEqual({ ...plan, date: destination, status: "updated" });
  expect(result.body.swappedPlan).toEqual({ ...otherPlan, date: plan.date, status: "updated" });
  expect((await get("/" + plan.date, "two")).body.plan).toBeNull();
  const next = await api.post(path + "/" + destination + "/move")
    .set("x-test-user", "one").set("If-Match", String(result.body.revision))
    .send({ destination: "2026-12-22", targetRevision: 0, swap: false }).expect(200);
  expect(next.body.plan.date).toBe("2026-12-22");
  expect((await get("/" + destination)).body.plan).toBeNull();
});

test("rolls back a move if the destination insert fails", async () => {
  const saved = await put(plan).expect(200);
  await new Promise((resolve, reject) => db.exec(`
    CREATE TRIGGER reject_move BEFORE INSERT ON daily_plans
      WHEN NEW.date = '2026-12-21'
      BEGIN SELECT RAISE(ABORT, 'rejected'); END;
  `, (error) => error ? reject(error) : resolve()));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await api.post(path + "/" + plan.date + "/move").set("x-test-user", "one")
      .set("If-Match", String(saved.body.revision))
      .send({ destination: "2026-12-21", targetRevision: 0, swap: false }).expect(500);
    expect((await get("/" + plan.date)).body).toEqual({ plan, revision: saved.body.revision });
    expect((await get("/2026-12-21")).body.plan).toBeNull();
  } finally { log.mockRestore(); }
});

test("migrates existing plans without losing data and can initialize again", async () => {
  const existing = new sqlite3.Database(":memory:");
  try {
    await new Promise((resolve, reject) => existing.exec(`
      CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(user_id, date));
    `, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve, reject) => existing.run(
      "INSERT INTO daily_plans VALUES (?, ?, ?)", ["one", plan.date, JSON.stringify(plan)],
      (error) => error ? reject(error) : resolve()));
    const app = express().use(express.json()).use(path, createRouter(existing));
    const first = await request(app).get(path + "/" + plan.date).set("x-test-user", "one").expect(200);
    expect(first.body).toEqual({ plan, revision: 1 });
    const secondApp = express().use(express.json()).use(path, createRouter(existing));
    await request(secondApp).get(path + "/" + plan.date).set("x-test-user", "one")
      .expect(200, { plan, revision: 1 });
  } finally {
    await new Promise((resolve, reject) => existing.close((error) => error ? reject(error) : resolve()));
  }
});

test("serializes conditional writes from separate database connections", async () => {
  const fs = require("fs");
  const os = require("os");
  const pathModule = require("path");
  const filename = pathModule.join(os.tmpdir(), `daily-plan-${process.pid}-${Date.now()}.db`);
  const firstDb = new sqlite3.Database(filename);
  const secondDb = new sqlite3.Database(filename);
  try {
    await new Promise((resolve, reject) => firstDb.exec(`CREATE TABLE session_installation_policy
      (id INTEGER PRIMARY KEY, default_format TEXT); INSERT INTO session_installation_policy VALUES (1, 'v1');`,
    (error) => error ? reject(error) : resolve()));
    const firstApp = express().use(express.json()).use(path, createRouter(firstDb));
    const secondApp = express().use(express.json()).use(path, createRouter(secondDb));
    const [first, second] = await Promise.all([firstApp, secondApp].map((app) =>
      request(app).put(path + "/" + plan.date).set("x-test-user", "one")
        .set("If-Match", "0").send(plan)));
    expect([first.status, second.status].sort()).toEqual([200, 409]);
  } finally {
    await Promise.all([firstDb, secondDb].map((connection) => new Promise((resolve, reject) =>
      connection.close((error) => error ? reject(error) : resolve()))));
    fs.unlinkSync(filename);
  }
});

test("moving and deleting one user's plans leaves another user's dates untouched", async () => {
  const destination = "2026-12-21";
  const alice = await put(plan).expect(200);
  const bobPlan = { ...plan, plan_notes: "Bob" };
  await api.put(path + "/" + plan.date).set("x-test-user", "two").set("If-Match", "0").send(bobPlan).expect(200);
  const bobTarget = { ...bobPlan, date: destination };
  await api.put(path + "/" + destination).set("x-test-user", "two").set("If-Match", "0").send(bobTarget).expect(200);
  const moved = await api.post(path + "/" + plan.date + "/move").set("x-test-user", "one")
    .set("If-Match", String(alice.body.revision))
    .send({ destination, targetRevision: 0, swap: false }).expect(200);
  expect((await get("/" + plan.date, "two")).body.plan).toEqual(bobPlan);
  expect((await get("/" + destination, "two")).body.plan).toEqual(bobTarget);
  await api.delete(path + "/" + destination).set("x-test-user", "one")
    .set("If-Match", String(moved.body.revision)).expect(200);
  expect((await get("/" + destination, "two")).body.plan).toEqual(bobTarget);
});

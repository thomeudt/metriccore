const express = require("express");
const request = require("supertest");
const sqlite = require("sqlite3");
const fs = require("node:fs");
const os = require("node:os");
const nodePath = require("node:path");

// The plan loader reads <cwd>/plans: use the bundled template plus a PLAN v2 fixture.
const workdir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "metriccore-plans-"));
fs.mkdirSync(nodePath.join(workdir, "plans"));
for (const file of ["../plans/hybrid_gym-and-bike.json", "fixtures/planpack.v2.json"]) {
  fs.copyFileSync(nodePath.join(__dirname, file), nodePath.join(workdir, "plans", nodePath.basename(file)));
}
const cwd = jest.spyOn(process, "cwd").mockReturnValue(workdir);
const { loadAllPlans, upsertUserPlan, getUserPlanVariant } = require("../config/plans");
loadAllPlans();
cwd.mockRestore();
afterAll(() => fs.rmSync(workdir, { recursive: true, force: true }));
const { buildPlanContextForUserAndDate } = require("../services/trainingPlanContext");
const createRouter = require("../routes/masterplanRoutes");
const createTrainingRouter = require("../routes/trainingRoutes");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    const userId = req.get("x-test-user");
    return userId ? { userId } : (res.sendStatus(401), null);
  },
}));

const planId = "test_planpack_plan";
const path = "/api/coach/masterplan";
const block = (section, value) =>
  ["```json metriccore:" + section, JSON.stringify(value), "```"].join("\n");
let db, api;
beforeEach(async () => {
  db = new sqlite.Database(":memory:");
  const router = createRouter(db);
  api = request(express().use(express.json())
    .use(path, router).use("/api/training/masterplan", router));
  await upsertUserPlan(db, "owner", planId);
  await upsertUserPlan(db, "other", planId);
});
afterEach(() => new Promise((resolve) => db.close(resolve)));

const read = (suffix = "", user = "owner") => api.get(path + suffix).set("x-test-user", user);
const save = (markdown, options = {}) =>
  api
    .put(path)
    .set("x-test-user", "owner")
    .send({ plan_id: planId, expected_version: 1, version: 2, markdown, ...options });

test("requires a string date before deriving annual body-composition goals", () => {
  const plan = { id: "test", data: { goals: { body_comp: {
    summer_2026: { target_weight_kg: 81 },
  } } } };
  expect(buildPlanContextForUserAndDate(plan, "2026-12-20").long_term_weight_goal_kg).toBe(81);
  expect(() => buildPlanContextForUserAndDate(plan, ["2026-12-20", "2027-01-01"]))
    .toThrow(new TypeError("targetDateIso must be a string"));
});

test("imports a complete plan and serves its revisions only to the same user", async () => {
  await api.get(path).expect(401);
  const original = loadAllPlans()[planId];
  const initial = await read().expect(200);
  expect(initial.body).toMatchObject({ plan_id: planId, version: 1 });
  await save(initial.body.markdown).expect(200);
  let plan = await getUserPlanVariant(db, "owner");
  expect(plan.data).toEqual(JSON.parse(JSON.stringify(original.data)));

  const phase = {
    name: "New phase",
    phase_id: "winter",
    start_date: "2026-12-01",
    end_date: "2027-01-31",
    ftp_target_W: 267,
    target_weight_kg: 81,
    weekly_template: { sunday: { type: "Ride", session: "Endurance" } },
  };
  const markdown = "Updated intent\n\n" + block("training.macrocycle", [phase]);
  await save(markdown, { expected_version: 2, version: 3 }).expect(200);
  plan = await getUserPlanVariant(db, "owner");
  expect(plan.data.goals).toEqual(original.data.goals);
  expect(buildPlanContextForUserAndDate(plan, "2026-12-20")).toMatchObject({
    macro_phase: { phase_id: "winter" },
    ftp_target: 267,
    body_comp_goal: { target_weight_kg: 81 },
    masterplan_version: 3,
    strategy: "Updated intent",
    training_day: { session: "Endurance" },
  });
  expect(buildPlanContextForUserAndDate(plan, "2027-02-01").macro_phase).toBeNull();
  expect((await read("?section=strategy").expect(200)).body.markdown).toBe("Updated intent");
  expect((await read("?version=1").expect(200)).body.markdown).toBe(initial.body.markdown);
  expect(
    (await read("/history?limit=2&offset=1").expect(200)).body.items.map((x) => x.version),
  ).toEqual([2, 1]);
  await read("?version=3", "other").expect(404);
});

test("rejects competing edits, invalid phase data and edits to a previous selection", async () => {
  await save(
    block("training.macrocycle", [
      { name: "Bad", start_date: "2026-02-30", end_date: "2026-03-01" },
    ]),
  ).expect(400);
  const results = await Promise.all([save("First edit"), save("Second edit")]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect((await read("/history").expect(200)).body.items).toHaveLength(2);
  await upsertUserPlan(db, "owner", "hybrid_gym-and-bike");
  await save("Wrong selection", { expected_version: 2, version: 3 }).expect(409);
  expect((await read().expect(200)).body.plan_id).toBe("hybrid_gym-and-bike");
});

test("legacy and training masterplan paths have identical behavior and authorization", async () => {
  const training = "/api/training/masterplan";
  for (const suffix of ["", "/history", "?section=strategy", "?version=999"]) {
    const legacy = await api.get(path + suffix).set("x-test-user", "owner");
    const current = await api.get(training + suffix).set("x-test-user", "owner");
    expect(current.status).toBe(legacy.status);
    expect(current.body).toEqual(legacy.body);
    await api.get(path + suffix).expect(401);
    await api.get(training + suffix).expect(401);
  }
  const invalid = { plan_id: planId, expected_version: 99, markdown: "Stale" };
  const legacy = await api.put(path).set("x-test-user", "owner").send(invalid);
  const current = await api.put(training).set("x-test-user", "owner").send(invalid);
  expect(current.status).toBe(legacy.status);
  expect(current.body).toEqual(legacy.body);
  await api.put(path).send(invalid).expect(401);
  await api.put(training).send(invalid).expect(401);
  const saved = await api.put(training).set("x-test-user", "owner")
    .send({ plan_id: planId, expected_version: 1, markdown: "Changed via training" }).expect(200);
  expect(saved.body.version).toBe(2);
  expect((await read("?section=strategy").expect(200)).body.markdown).toBe("Changed via training");
});

test("both dashboards preserve a real masterplan phase, FTP target and actuals", async () => {
  const phase = {
    name: "Build",
    start_date: "2026-12-01",
    end_date: "2026-12-31",
    ftp_target_W: 267,
    weekly_template: { sunday: { type: "Ride", session: "Endurance" } },
  };
  await save(block("training.macrocycle", [phase])).expect(200);
  const competitions = [
    { name: "Road event", date: "2027-01-03", sport: "bike" },
    { name: "Strength event", date: "2027-01-10", sport: "gym" },
  ];
  const goals = structuredClone(loadAllPlans()[planId].data.goals);
  goals.performance = { ...goals.performance, competitions };
  await save(block("goals", goals), { expected_version: 2, version: 3 }).expect(200);
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT);
    INSERT INTO actuals VALUES (1, 'owner', '2026-12-19', '{"morning_weight_kg":82,"stress":2}');
  `, (error) => error ? reject(error) : resolve()));
  const dashboard = request(express().use(createTrainingRouter(db)));
  const legacy = await dashboard.get("/api/coach/dashboard?date=2026-12-20")
    .set("x-test-user", "owner").expect(200);
  const current = await dashboard.get("/api/training/dashboard?date=2026-12-20")
    .set("x-test-user", "owner").expect(200);
  expect(current.body).toEqual(legacy.body);
  expect(current.body).toMatchObject({
    masterplan_version: 3,
    macro_phase: phase,
    snapshot: { latest_date: "2026-12-19", latest_weight_kg: 82, latest_stress: 2, ftp_target: 267 },
    training_day: { session: "Endurance" },
    performance_goals: { competitions },
  });
});

test("users without a selection get the neutral template", async () => {
  const response = await read("", "newcomer").expect(200);
  expect(response.body).toMatchObject({ plan_id: "hybrid_gym-and-bike", version: 1 });
  const template = loadAllPlans()["hybrid_gym-and-bike"];
  const text = JSON.stringify(template);
  expect(text).not.toMatch(/athlete_name|height|weight|injur|diet|kfa|ftp_/i);
  expect(template.data.training.macrocycle).toEqual([]);
  const context = buildPlanContextForUserAndDate(await getUserPlanVariant(db, "newcomer"), "2030-01-01");
  expect(context).toMatchObject({
    macro_phase: null, ftp_target: null, long_term_weight_goal_kg: null, nutrition: null,
    training_day: { type: "Ride", session: "Rad Grundlage Z2" },
  });
  await api.put(path).set("x-test-user", "newcomer")
    .send({ plan_id: "hybrid_gym-and-bike", expected_version: 1, markdown: response.body.markdown })
    .expect(200);
});

test("an edited plan survives without a selection", async () => {
  await save("My edit").expect(200);
  await new Promise((resolve, reject) => db.run(
    "DELETE FROM user_settings WHERE user_id = 'owner'", (error) => error ? reject(error) : resolve(),
  ));
  expect((await read().expect(200)).body).toMatchObject({ plan_id: planId, version: 2 });
});

test("replacing the bundled template keeps a plan already stored for a user", async () => {
  const id = "hybrid_gym-and-bike";
  await upsertUserPlan(db, "owner", id);
  await read().expect(200);
  const stored = { ...loadAllPlans()[id], label: "Stored before the template" };
  await new Promise((resolve, reject) => db.run(
    "UPDATE masterplan_versions SET snapshot = ? WHERE user_id = 'owner' AND plan_id = ?",
    [JSON.stringify(stored), id], (error) => error ? reject(error) : resolve(),
  ));
  expect((await read().expect(200)).body.label).toBe("Stored before the template");
});

test("plan selection offers templates and own stored plans only", async () => {
  const training = request(express().use(express.json()).use(createTrainingRouter(db)));
  const as = (call, user) => call.set("x-test-user", user);
  const ids = async (user) => (await as(training.get("/api/training/plans"), user).expect(200))
    .body.plans.map((plan) => plan.id);
  const select = (user, plan_id) =>
    as(training.post("/api/training/plan/selection"), user).send({ plan_id });
  const own = { id: "private_plan", label: "Private", description: "", data: { goals: {}, training: { macrocycle: [] } } };
  await read().expect(200);
  for (const [version, label] of [[1, "Old"], [2, "Private"]]) {
    await new Promise((resolve, reject) => db.run(
      "INSERT INTO masterplan_versions(user_id,plan_id,version,snapshot) VALUES('owner',?,?,?)",
      [own.id, version, JSON.stringify({ ...own, label })], (error) => error ? reject(error) : resolve(),
    ));
  }
  expect(await ids("owner")).toContain("private_plan");
  expect(await ids("owner")).toContain("hybrid_gym-and-bike");
  expect(await ids("other")).not.toContain("private_plan");
  await select("other", "private_plan").expect(400);
  await select("other", "toString").expect(400);

  // The owner can leave the private plan and return to it although no file contains it.
  await select("owner", "hybrid_gym-and-bike").expect(200);
  await select("owner", "private_plan").expect(200);
  expect((await read().expect(200)).body).toMatchObject({ plan_id: "private_plan", label: "Private", version: 2 });
});

test("only the neutral template is bundled for all users", () => {
  const files = fs.readdirSync(nodePath.join(__dirname, "../plans"))
    .filter((file) => file.endsWith(".json") && !file.endsWith(".local.json"));
  expect(files).toEqual(["hybrid_gym-and-bike.json"]);
});

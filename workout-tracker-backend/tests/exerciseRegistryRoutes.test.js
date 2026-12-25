const express = require("express");
const sqlite3 = require("sqlite3");
const request = require("supertest");
const createRouter = require("../routes/exerciseRegistryRoutes");
const { all, run } = require("../services/dailyPlanStore");
const { createHash } = require("node:crypto");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    if (req.get("x-test-user")) return { userId: req.get("x-test-user") };
    res.sendStatus(401);
    return null;
  },
}));

let db, api;
const path = "/api/exercises";
const as = (method, suffix, user = "one") => api[method](path + suffix).set("x-test-user", user);

beforeEach(async () => {
  db = new sqlite3.Database(":memory:");
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE actuals (id INTEGER PRIMARY KEY, date TEXT NOT NULL, data TEXT NOT NULL, user_id TEXT NOT NULL);
    CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE masterplan_versions (user_id TEXT NOT NULL, plan_id TEXT NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL, snapshot TEXT NOT NULL);
  `, (error) => error ? reject(error) : resolve()));
  await run(db, "INSERT INTO actuals VALUES (?, ?, ?, ?)", [1, "2026-01-01", JSON.stringify({ gym: { sets: [{ exercise: "Beinpresse" }, { exercise: " Unknown machine " }] } }), "one"]);
  await run(db, "INSERT INTO actuals VALUES (?, ?, ?, ?)", [2, "2026-01-01", JSON.stringify({ gym: { sets: [{ exercise: null }] } }), "one"]);
  await run(db, "INSERT INTO actuals VALUES (?, ?, ?, ?)", [3, "2026-01-01", JSON.stringify({ gym: { sets: [{ exercise: "Private other athlete" }] } }), "two"]);
  await run(db, "INSERT INTO daily_plans VALUES (?, ?, ?, ?)", ["one", "2026-01-02", JSON.stringify({ gym: { targets: [{ exercise: "Latzug" }] } }), 1]);
  const plan = { id: "p", data: { training: { gym_session_templates: { upper: {
    main_movements: ["Brustpresse", "Beinpresse oder Kniebeuge"], accessory: [],
  } } } } };
  await run(db, "INSERT INTO masterplan_versions VALUES (?, ?, ?, ?, ?)", ["one", "p", 2, "2026-01-01", JSON.stringify(plan)]);
  api = request(express().use(express.json()).use(path, createRouter(db)));
});
afterEach(() => new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve())));

test("keeps personal exercise settings isolated and validates revisions and variants", async () => {
  await api.get(path).expect(401);
  const created = (await as("post", "/personal").send({
    name: "My press", exercise_id: "leg-press", equipment_settings: "Seat 3", notes: "Own machine",
  }).expect(201)).body.exercise;
  expect(created).toMatchObject({ name: "My press", exercise_id: "leg-press", revision: 1 });
  const other = (await as("get", "", "two").expect(200)).body;
  expect(other.personal).toEqual([]);
  expect(other.catalog.exercises.length).toBeGreaterThanOrEqual(40);
  await as("put", `/personal/${created.id}`, "two").send({ revision: 1, name: "Other" }).expect(404);
  await as("put", `/personal/${created.id}`).send({ revision: 1, equipment_settings: "Seat 4" }).expect(200);
  await as("put", `/personal/${created.id}`).send({ revision: 1, name: "Old" }).expect(409);
  await as("post", "/personal").send({ name: "Bad", exercise_id: "leg-press", variant_id: "rope" }).expect(400);
  expect((await as("get", "").expect(200)).body.personal[0]).toMatchObject({
    name: "My press", notes: "Own machine", equipment_settings: "Seat 4", revision: 2,
  });
});

test("serializes concurrent edits and repeat reconciliation without duplicates", async () => {
  const created = (await as("post", "/personal").send({ name: "Mine" }).expect(201)).body.exercise;
  const updates = await Promise.all(["First", "Second"].map((name) =>
    as("put", `/personal/${created.id}`).send({ revision: 1, name })));
  expect(updates.map((result) => result.status).sort()).toEqual([200, 409]);
  const report = (await as("get", "/coverage").expect(200)).body;
  const reconciled = await Promise.all([0, 1].map(() =>
    as("post", "/coverage/reconcile").send({ fingerprint: report.fingerprint })));
  expect(reconciled.map((result) => result.status)).toEqual([200, 200]);
  expect(reconciled[0].body.occurrences.map((entry) => entry.personal_id))
    .toEqual(reconciled[1].body.occurrences.map((entry) => entry.personal_id));
});

test("inventories sources without writes and reconciles repeatably without rewriting history", async () => {
  const before = await all(db, "SELECT id, data FROM actuals ORDER BY id");
  const report = (await as("get", "/coverage").expect(200)).body;
  expect(report.occurrences).toHaveLength(6);
  expect(report.duplicate_dates).toEqual([{ date: "2026-01-01", ids: ["1", "2"] }]);
  expect(report.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "ambiguous_exercise_text" })]));
  expect(report.occurrences.find((item) => item.original_name === "Beinpresse").candidates)
    .toEqual([{ exercise_id: "leg-press", variant_id: null }]);
  expect((await as("get", "").expect(200)).body.personal).toEqual([]);
  const first = (await as("post", "/coverage/reconcile").send({ fingerprint: report.fingerprint }).expect(200)).body;
  expect(first.coverage).toEqual({ mapped: 6, total: 6, complete: false });
  expect(new Set(first.occurrences.map((item) => item.personal_id)).size).toBe(6);
  const again = (await as("post", "/coverage/reconcile").send({ fingerprint: report.fingerprint }).expect(200)).body;
  expect(again.occurrences.map((item) => item.personal_id)).toEqual(first.occurrences.map((item) => item.personal_id));
  expect(await all(db, "SELECT id, data FROM actuals ORDER BY id")).toEqual(before);
  const other = (await as("get", "/coverage", "two").expect(200)).body;
  expect(JSON.stringify(other)).not.toContain("Unknown machine");
  expect(JSON.stringify(other)).not.toContain(first.occurrences[0].personal_id);

  await run(db, "UPDATE actuals SET data = ? WHERE id = 1", [JSON.stringify({ gym: { sets: [{ exercise: "New machine" }] } })]);
  await as("post", "/coverage/reconcile").send({ fingerprint: report.fingerprint }).expect(409);
  const changed = (await as("get", "/coverage").expect(200)).body;
  expect(changed.occurrences.find((item) => item.original_name === "New machine").personal_id).toBeNull();
});

test("preserves existing mappings during upgrade but invalidates them after a reverted edit", async () => {
  const first = (await as("get", "/coverage").expect(200)).body;
  const mapped = (await as("post", "/coverage/reconcile").send({ fingerprint: first.fingerprint }).expect(200)).body;
  const occurrence = mapped.occurrences.find((item) => item.source === "actuals" && item.record_id === "1");
  const [row] = await all(db, "SELECT id, date, data FROM actuals WHERE id = 1");
  const oldVersion = createHash("sha256").update(JSON.stringify([String(row.id), row.date, row.data])).digest("hex");
  await run(db, `UPDATE exercise_occurrence_mappings SET source_version = ?
    WHERE user_id = 'one' AND source = 'actuals' AND record_id = '1'`, [oldVersion]);
  await run(db, "DELETE FROM exercise_source_revision_migrations WHERE source = 'actuals'");
  await require("../services/exerciseRegistry").initialize(db);
  const upgraded = (await as("get", "/coverage").expect(200)).body;
  expect(upgraded.occurrences.find((item) => item.source === "actuals" && item.location === occurrence.location
    && item.record_id === "1").personal_id).toBe(occurrence.personal_id);
  await run(db, "UPDATE actuals SET data = ? WHERE id = 1", ['{"gym":{"sets":[]}}']);
  await run(db, "UPDATE actuals SET data = ? WHERE id = 1", [row.data]);
  const reverted = (await as("get", "/coverage").expect(200)).body;
  expect(reverted.fingerprint).not.toBe(upgraded.fingerprint);
  expect(reverted.occurrences.find((item) => item.source === "actuals" && item.record_id === "1").personal_id).toBeNull();
  await as("post", "/coverage/reconcile").send({ fingerprint: upgraded.fingerprint }).expect(409);
});

test("reports malformed records and requires explicit user-owned mappings", async () => {
  await run(db, "INSERT INTO actuals (id, date, data, user_id) VALUES (?, ?, ?, ?)", [4, "2026-01-03", "{bad", "one"]);
  const report = (await as("get", "/coverage").expect(200)).body;
  expect(report.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "invalid_json" })]));
  const occurrence = report.occurrences[0];
  const personal = (await as("post", "/personal", "two").send({ name: "Other" }).expect(201)).body.exercise;
  const mapping = { fingerprint: report.fingerprint, source: occurrence.source, record_id: occurrence.record_id,
    source_version: occurrence.source_version, location: occurrence.location, personal_id: personal.id };
  await as("put", "/coverage/mapping").send(mapping).expect(404);
  const own = (await as("post", "/personal").send({ name: "Mine" }).expect(201)).body.exercise;
  const assigned = (await as("put", "/coverage/mapping").send({ ...mapping, personal_id: own.id }).expect(200)).body;
  expect(assigned.occurrences[0].personal_id).toBe(own.id);
  expect(assigned.coverage.complete).toBe(false);
});

test("recognizes recorded personal IDs without merging other users' identities", async () => {
  const own = (await as("post", "/personal").send({ name: "Mine", exercise_id: "leg-press" }).expect(201)).body.exercise;
  const other = (await as("post", "/personal", "two").send({ name: "Other" }).expect(201)).body.exercise;
  await run(db, "INSERT INTO actuals (id, date, data, user_id) VALUES (?, ?, ?, ?)", [5, "2026-01-05", JSON.stringify({ gym: { sets: [
    { exercise: "Mine", personal_exercise_id: own.id, exercise_id: "leg-press" },
    { exercise: "Other", personal_exercise_id: other.id },
  ] } }), "one"]);
  const report = (await as("get", "/coverage").expect(200)).body;
  expect(report.occurrences.find((entry) => entry.original_name === "Mine"))
    .toMatchObject({ personal_id: own.id, classification: { exercise_id: "leg-press", variant_id: null } });
  expect(report.occurrences.find((entry) => entry.original_name === "Other").personal_id).toBeNull();
  expect(report.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "invalid_personal_reference" })]));
  const reconciled = (await as("post", "/coverage/reconcile").send({ fingerprint: report.fingerprint }).expect(200)).body;
  expect(reconciled.occurrences.find((entry) => entry.original_name === "Mine").personal_id).toBe(own.id);
  expect(reconciled.coverage.complete).toBe(false);
});

test("treats general notes and unknown gym fields as reviewable text", async () => {
  await run(db, "INSERT INTO actuals (id, date, data, user_id) VALUES (?, ?, ?, ?)", [5, "2026-01-05", JSON.stringify({
    notes: "Additional leg press", gym: { sets: [], legacy: { movements: ["Calf raises"] } },
  }), "one"]);
  const report = (await as("get", "/coverage").expect(200)).body;
  expect(report.blockers).toEqual(expect.arrayContaining([
    expect.objectContaining({ location: "/notes", raw_value: "Additional leg press", reviewable: true }),
    expect.objectContaining({ location: "/gym/legacy/movements/0", raw_value: "Calf raises", reviewable: true }),
  ]));
});

test("resolves ambiguous text only by explicit, revision-bound source spans", async () => {
  const report = (await as("get", "/coverage").expect(200)).body;
  const item = report.blockers.find((blocker) => blocker.reason === "ambiguous_exercise_text");
  expect(item.raw_value).toBe("Beinpresse oder Kniebeuge");
  const review = { fingerprint: report.fingerprint, source: item.source, record_id: item.record_id,
    source_version: item.source_version, location: item.location, reason: item.reason };
  await as("put", "/coverage/review").send({ ...review, spans: [] }).expect(400);
  await as("put", "/coverage/review").send({ ...review, spans: [[0, 40]] }).expect(400);
  const reviewed = (await as("put", "/coverage/review").send({ ...review, spans: [[0, 10], [16, 25]] }).expect(200)).body;
  expect(reviewed.blockers).toHaveLength(0);
  expect(reviewed.occurrences.map((entry) => entry.original_name)).toEqual(expect.arrayContaining(["Beinpresse", "Kniebeuge"]));
  expect(reviewed.coverage.complete).toBe(false);
  const mapped = (await as("post", "/coverage/reconcile").send({ fingerprint: reviewed.fingerprint }).expect(200)).body;
  expect(mapped.coverage).toEqual({ mapped: 7, total: 7, complete: true });
  await as("put", "/coverage/review").send({ ...review, spans: [[0, 10], [16, 25]] }).expect(409);
  const plan = JSON.parse((await all(db, "SELECT snapshot FROM masterplan_versions WHERE user_id = ?", ["one"]))[0].snapshot);
  plan.data.training.gym_session_templates.upper.main_movements[1] = "Beinpresse oder Frontkniebeuge";
  await run(db, "UPDATE masterplan_versions SET snapshot = ? WHERE user_id = ?", [JSON.stringify(plan), "one"]);
  const changed = (await as("get", "/coverage").expect(200)).body;
  expect(changed.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "ambiguous_exercise_text" })]));
  expect(changed.coverage.complete).toBe(false);
});

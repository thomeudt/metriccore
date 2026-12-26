const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    const userId = req.get("X-Test-User");
    return userId ? { userId } : (res.sendStatus(401), null);
  },
}));

const { createPlannerRouter } = require("../routes/plannerRoutes");
const { ensurePlannerSchema } = require("../services/plannerStore");

describe("per-user planner API", () => {
  let db;
  let app;

  beforeEach(async () => {
    db = new sqlite3.Database(":memory:");
    await ensurePlannerSchema(db);
    app = express();
    app.use(express.json({ limit: "1mb" }));
    app.use(createPlannerRouter(db));
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
  });

  test("isolates FTP values and workout documents between users", async () => {
    await request(app).get("/api/planner/ftp").set("X-Test-User", "alice")
      .expect(200).expect(({ body }) =>
        expect(body).toEqual({ reference_ftp: null, working_ftp: null }));
    await request(app).put("/api/planner/ftp").set("X-Test-User", "alice")
      .send({ reference_ftp: 240, working_ftp: 250 }).expect(200);
    await request(app).put("/api/planner/ftp").set("X-Test-User", "bob")
      .send({ reference_ftp: 180, working_ftp: 190 }).expect(200);

    await request(app).put("/api/planner/workouts/wk_1").set("X-Test-User", "alice")
      .send({ workout_id: "wk_1", original: { name: "Intervals" }, xml: "<workout/>" })
      .expect(200).expect(({ body }) => expect(body).toEqual({ workout_id: "wk_1" }));
    await request(app).get("/api/planner/workouts/wk_1").set("X-Test-User", "alice")
      .expect(200).expect(({ body }) => expect(body).toEqual({
        workout_id: "wk_1", original: { name: "Intervals" }, xml: "<workout/>",
      }));
    await request(app).get("/api/planner/workouts/wk_1").set("X-Test-User", "bob").expect(404);
    await request(app).get("/api/planner/ftp").set("X-Test-User", "alice")
      .expect(200).expect(({ body }) => expect(body).toEqual({
        reference_ftp: 240, working_ftp: 250,
      }));
  });

  test("stores and deletes scheduled records only for the current user", async () => {
    const scheduled = {
      uid: "stable-uid",
      date: "2026-12-24",
      workout_id: "wk_2",
      event_id: 4521,
    };
    await request(app).put("/api/planner/scheduled-workouts/stable-uid")
      .set("X-Test-User", "alice").send(scheduled)
      .expect(200).expect(({ body }) => expect(body).toEqual({ saved: true }));
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-01&to=2026-12-31")
      .set("X-Test-User", "alice").expect(200)
      .expect(({ body }) => expect(body.items).toEqual([scheduled]));
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-01&to=2026-12-31")
      .set("X-Test-User", "bob").expect(200).expect(({ body }) => expect(body.items).toEqual([]));
    await request(app).delete("/api/planner/scheduled-workouts/4521")
      .set("X-Test-User", "bob").expect(200).expect(({ body }) => expect(body).toEqual({ deleted: true }));
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-01&to=2026-12-31")
      .set("X-Test-User", "alice").expect(200)
      .expect(({ body }) => expect(body.items).toEqual([scheduled]));
    await request(app).delete("/api/planner/scheduled-workouts/4521")
      .set("X-Test-User", "alice").expect(200);
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-01&to=2026-12-31")
      .set("X-Test-User", "alice").expect(200).expect(({ body }) => expect(body.items).toEqual([]));
  });

  test("protects linked workouts and events from legacy planner replacements", async () => {
    const workout = { workout_id: "wk", original: { name: "Ride" }, xml: "<workout/>" };
    const event = { uid: "uid", date: "2026-12-24", workout_id: "wk", event_id: 45 };
    const putWorkout = (user, body) => request(app).put("/api/planner/workouts/wk")
      .set("X-Test-User", user).send(body);
    const putEvent = (user, uid, body) => request(app).put(`/api/planner/scheduled-workouts/${uid}`)
      .set("X-Test-User", user).send(body);
    await putWorkout("alice", workout).expect(200);
    await putEvent("alice", "uid", event).expect(200);
    await promisify(db.run.bind(db))("CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT)");
    const day = { version: "DAY_PLAN v2", date: event.date, status: "planned", sessions: [{
      session_id: "ride", sport: "cycling", exercises: [],
      workout_link: { workout_id: "wk", uid: "uid", provider: "intervals", event_id: 45 },
    }] };
    await promisify(db.run.bind(db))("INSERT INTO session_v2_days VALUES (?, ?, ?, ?)",
      ["alice", "plan", day.date, JSON.stringify(day)]);

    await putWorkout("alice", workout).expect(200);
    await putWorkout("alice", { ...workout, xml: "<different/>" }).expect(409);
    await putEvent("alice", "uid", event).expect(200);
    await putEvent("alice", "uid", { ...event, date: "2026-12-25" }).expect(409);
    await putEvent("alice", "alias", { ...event, uid: "alias" }).expect(409);
    await request(app).delete("/api/planner/scheduled-workouts/45")
      .set("X-Test-User", "alice").expect(409);
    await putWorkout("bob", { ...workout, xml: "<different/>" }).expect(200);
    await putEvent("bob", "uid", event).expect(200);
    await request(app).delete("/api/planner/scheduled-workouts/45").set("X-Test-User", "bob").expect(200);
    await request(app).get("/api/planner/workouts/wk").set("X-Test-User", "alice")
      .expect(200).expect(({ body }) => expect(body.xml).toBe("<workout/>"));
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-01&to=2026-12-31")
      .set("X-Test-User", "alice").expect(200).expect(({ body }) => expect(body.items).toEqual([event]));
  });

  test.each(["prepared", "inflight", "uncertain"])("blocks scheduled writes for %s v2 operations", async (state) => {
    const run = promisify(db.run.bind(db));
    await run("CREATE TABLE session_v2_workout_sync (user_id TEXT, state TEXT, uid TEXT, event_id INTEGER)");
    await run("INSERT INTO session_v2_workout_sync VALUES (?, ?, ?, ?)", ["alice", state, "pending", 45]);
    const event = { uid: "pending", date: "2026-12-24", workout_id: "wk", event_id: 46 };
    await request(app).put("/api/planner/scheduled-workouts/pending").set("X-Test-User", "alice")
      .send(event).expect(409);
    await request(app).put("/api/planner/scheduled-workouts/other").set("X-Test-User", "alice")
      .send({ ...event, uid: "other", event_id: 45 }).expect(409);
    await request(app).delete("/api/planner/scheduled-workouts/45").set("X-Test-User", "alice").expect(409);
    await request(app).put("/api/planner/scheduled-workouts/pending").set("X-Test-User", "bob")
      .send(event).expect(200);
    await run("UPDATE session_v2_workout_sync SET state = 'completed'");
    await request(app).put("/api/planner/scheduled-workouts/pending").set("X-Test-User", "alice")
      .send(event).expect(200);
  });

  test.each(["prepared", "inflight", "uncertain"])("protects previous scheduled identities during %s operations", async (state) => {
    const event = { uid: "old-uid", date: "2026-12-24", workout_id: "wk", event_id: 45 };
    const put = (user, body) => request(app).put(`/api/planner/scheduled-workouts/${body.uid}`)
      .set("X-Test-User", user).send(body);
    await put("alice", event).expect(200);
    const run = promisify(db.run.bind(db));
    await run("CREATE TABLE session_v2_workout_sync (user_id TEXT, state TEXT, uid TEXT, event_id INTEGER)");
    await run("INSERT INTO session_v2_workout_sync VALUES (?, ?, ?, ?)", ["alice", state, "other-uid", 45]);
    await put("alice", { ...event, event_id: 46 }).expect(409);
    await put("alice", { ...event, uid: "unrelated", event_id: 46 }).expect(200);
    await put("bob", { ...event, event_id: 46 }).expect(200);
    await run("UPDATE session_v2_workout_sync SET uid = ?, event_id = NULL", ["old-uid"]);
    await request(app).delete("/api/planner/scheduled-workouts/45").set("X-Test-User", "alice").expect(409);
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-24&to=2026-12-24")
      .set("X-Test-User", "alice").expect(200)
      .expect(({ body }) => expect(body.items).toEqual(expect.arrayContaining([event])));
  });

  test("protects previous identities during unresolved legacy external writes", async () => {
    const event = { uid: "old-uid", date: "2026-12-24", workout_id: "wk", event_id: 45 };
    const put = (body) => request(app).put(`/api/planner/scheduled-workouts/${body.uid}`)
      .set("X-Test-User", "alice").send(body);
    await put(event).expect(200);
    await put({ ...event, uid: "alias" }).expect(200);
    const run = promisify(db.run.bind(db));
    await run("INSERT INTO session_v2_external_writes VALUES (?, ?, ?, ?, ?, ?)",
      ["alice", "event", "45", "operation", "inflight", "{}"]);
    await put({ ...event, event_id: 46 }).expect(409);
    await run("UPDATE session_v2_external_writes SET target_type = 'uid', target_value = 'old-uid'");
    await request(app).delete("/api/planner/scheduled-workouts/45").set("X-Test-User", "alice").expect(409);
    await request(app).get("/api/planner/scheduled-workouts?from=2026-12-24&to=2026-12-24")
      .set("X-Test-User", "alice").expect(200)
      .expect(({ body }) => expect(body.items).toHaveLength(2));
    await run("UPDATE session_v2_external_writes SET state = 'released'");
    await request(app).delete("/api/planner/scheduled-workouts/45").set("X-Test-User", "alice").expect(200);
  });

  test("rejects malformed ids, dates, and write bodies", async () => {
    await request(app).put("/api/planner/ftp").set("X-Test-User", "alice")
      .send({ reference_ftp: 0, working_ftp: 200 }).expect(400);
    await request(app).put("/api/planner/workouts/wk%24id").set("X-Test-User", "alice")
      .send({ workout_id: "wk$id", original: {}, xml: "<workout/>" }).expect(400);
    await request(app).put("/api/planner/workouts/wk_1").set("X-Test-User", "alice")
      .send({ workout_id: "wk_2", original: {}, xml: "<workout/>" }).expect(400);
    await request(app).get("/api/planner/scheduled-workouts?from=2026-02-31&to=2026-03-01")
      .set("X-Test-User", "alice").expect(400);
    await request(app).put("/api/planner/scheduled-workouts/uid_1").set("X-Test-User", "alice")
      .send({ uid: "uid_1", date: "2026-01-01", workout_id: "wk_1", event_id: -1 })
      .expect(400);
    await request(app).delete("/api/planner/scheduled-workouts/1?user_id=bob")
      .set("X-Test-User", "alice").expect(400);
  });
});

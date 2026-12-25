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

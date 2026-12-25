const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");

describe("API security regression tests", () => {
  let app;
  let db;

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    await promisify(db.exec.bind(db))(`
      CREATE TABLE actuals (
        id INTEGER PRIMARY KEY, date TEXT NOT NULL, data TEXT NOT NULL,
        user_id TEXT NOT NULL, CHECK (date <> 'invalid-fixture')
      );
      INSERT INTO actuals (date, data, user_id) VALUES
        ('2025-01-01', '{"date":"2025-01-01","marker":"original"}', 'owner'),
        ('2025-01-01', '{"date":"2025-01-01","marker":"original"}', 'former-owner');
    `);

    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => {
        const userId = req.get("X-Test-User");
        return userId ? { userId } : (res.sendStatus(401), null);
      },
    }));
    jest.doMock("../services/openaiClient", () => ({}));
    const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
      app = this;
    });
    try {
      require("../server");
    } finally {
      listen.mockRestore();
    }
  });

  afterAll(async () => {
    await promisify(db.close.bind(db))();
  });

  test("imports a backup from a former account into the signed-in account", async () => {
    const imported = await request(app)
      .post("/api/actuals/import").set("X-Test-User", "owner")
      .send({
        mode: "merge",
        items: [{
          user_id: "former-owner",
          data: { date: "2025-01-01", marker: "restored", userId: "former-owner" },
        }],
      }).expect(200);
    expect(imported.body).toMatchObject({ inserted: 0, updated: 1 });

    const own = await request(app).get("/api/actuals").set("X-Test-User", "owner").expect(200);
    expect(own.body.items[0].data).toEqual({ date: "2025-01-01", marker: "restored" });
    const former = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(former.body.items[0].data.marker).toBe("original");
  });

  test("keeps existing data when a replace import fails after deleting the old rows", async () => {
    await request(app).post("/api/actuals/import").set("X-Test-User", "former-owner").send({
      mode: "replace",
      items: [{ date: "2025-02-01" }, { date: "invalid-fixture" }],
    }).expect(500);

    const list = await request(app).get("/api/actuals").set("X-Test-User", "former-owner").expect(200);
    expect(list.body.items.map((row) => row.date)).toEqual(["2025-01-01"]);
  });

  test("authenticates before parsing JSON and enforces the route body limit", async () => {
    const oversized = { message: "x".repeat(33 * 1024) };
    await request(app).post("/api/nutrition/estimate").send(oversized).expect(401);
    await request(app).post("/api/nutrition/estimate").set("X-Test-User", "owner").send(oversized).expect(413);
  });

  test("does not serve legacy static upload URLs", async () => {
    await request(app).get("/api/uploads/photos/owner/2025-01-01/front.png").expect(404);
  });

  test("filters actuals before pagination and isolates single-entry reads", async () => {
    const add = async (date, user) => (await request(app).post("/api/actuals")
      .set("X-Test-User", user).send({ date, gym: { sets: [{ reps: 5, load: 10 }] } }).expect(201)).body.id;
    const first = await add("2025-03-01", "filter-owner");
    const second = await add("2025-03-02", "filter-owner");
    await add("2025-03-02", "other-owner");
    await add("2025-03-03", "filter-owner");
    await request(app).get(`/api/actuals/${first}`).expect(401);
    await request(app).get(`/api/actuals/${first}`).set("X-Test-User", "other-owner").expect(404);
    const single = await request(app).get(`/api/actuals/${first}`).set("X-Test-User", "filter-owner").expect(200);
    expect(single.body.item.data.gym.volume_kg).toBe(50);
    const list = await request(app).get("/api/actuals?from=2025-03-01&to=2025-03-02&limit=1")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(list.body.items[0].id).toBe(second);
    expect(list.body.pagination).toMatchObject({ total: 2, nextOffset: 1, hasMore: true });
    const page = await request(app).get("/api/actuals?from=2025-03-01&to=2025-03-02&limit=1&offset=1")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(page.body.items[0]).toEqual(single.body.item);
    await request(app).get("/api/actuals?from=2025-02-30").set("X-Test-User", "filter-owner").expect(400);
    await request(app).get("/api/actuals?from=2025-03-02&to=2025-03-01").set("X-Test-User", "filter-owner").expect(400);
    const fromOnly = await request(app).get("/api/actuals?from=2025-03-03")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(fromOnly.body.pagination.total).toBe(1);
    const toOnly = await request(app).get("/api/actuals?to=2025-03-01")
      .set("X-Test-User", "filter-owner").expect(200);
    expect(toOnly.body.pagination.total).toBe(1);
    expect(toOnly.body.items[0].id).toBe(first);
  });

  test.each([
    ["get", "/dashboard"], ["get", "/plans"], ["post", "/plans/reload"],
    ["get", "/plan/selection"], ["post", "/plan/selection"],
    ["get", "/masterplan"], ["put", "/masterplan"], ["get", "/masterplan/history"],
  ])("both mounted %s routes require authentication for %s", async (method, suffix) => {
    await request(app)[method](`/api/coach${suffix}`).expect(401);
    await request(app)[method](`/api/training${suffix}`).expect(401);
  });
});

test("AI quota applies across requests, resets, and isolates users", () => {
  const { allowAiRequest } = require("../services/aiRequestLimit");
  const now = jest.spyOn(Date, "now").mockReturnValue(20_000_000);
  const res = {
    set: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  try {
    for (let i = 0; i < 12; i++) expect(allowAiRequest("one", res)).toBe(true);
    expect(allowAiRequest("one", res)).toBe(false);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.set).toHaveBeenCalledWith("Retry-After", "600");
    expect(allowAiRequest("two", res)).toBe(true);
    now.mockReturnValue(20_600_000);
    expect(allowAiRequest("one", res)).toBe(true);
  } finally {
    now.mockRestore();
  }
});

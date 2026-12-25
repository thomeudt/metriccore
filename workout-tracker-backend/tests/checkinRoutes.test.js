const request = require('supertest');
const express = require('express');
const sqlite3 = require('sqlite3').verbose();

function runAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

function allAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

function getAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

describe('checkinRoutes', () => {
  let db;
  let app;

  beforeEach(async () => {
    jest.resetModules();

    // Mock requireUser to always return a test user
    jest.doMock('../config/auth.js', () => ({
      requireUser: async (req, res) => ({ userId: 1, email: 'test@example.com' }),
    }));

    // create in-memory sqlite db and tables
    db = new sqlite3.Database(':memory:');

    await runAsync(db, `CREATE TABLE measurements (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, weight_kg REAL, waist_narrow_cm REAL, navel_cm REAL)`);
    await runAsync(db, `CREATE TABLE photos (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, kind TEXT, path TEXT, mime TEXT, redacted INTEGER)`);

    // insert sample rows
    await runAsync(db, `INSERT INTO measurements (user_id, date, weight_kg, waist_narrow_cm, navel_cm) VALUES (1, '2024-12-01', 80, 90, 95)`);
    await runAsync(db, `INSERT INTO measurements (user_id, date, weight_kg, waist_narrow_cm, navel_cm) VALUES (1, '2025-01-01', 79, 89, 94)`);
    await runAsync(db, `INSERT INTO photos (user_id, date, kind, path, mime, redacted) VALUES (1, '2025-01-01', 'front', 'uploads/photo1.jpg', 'image/jpeg', 1)`);

    // require router after mocking
    const createCheckinRouter = require('../routes/checkinRoutes');
    const router = createCheckinRouter(db);

    app = express();
    app.use(express.json());
    app.use(router);
  });

  afterEach(() => {
    db.close();
  });

  test('GET /api/checkin/status returns status for date', async () => {
    const res = await request(app).get('/api/checkin/status').query({ date: '2025-01-01' }).expect(200);

    expect(res.body).toHaveProperty('date', '2025-01-01');
    expect(res.body).toHaveProperty('measurements');
    expect(res.body.measurements.exists).toBe(true);
    expect(res.body.photos).toHaveProperty('count', 1);
    expect(res.body.photos.have.front).toBe(true);
  });

  test('GET /api/checkin/status returns 400 when date missing', async () => {
    const res = await request(app).get('/api/checkin/status').expect(400);
    expect(res.body).toHaveProperty('error');
  });
  test("the removed check-in review endpoint returns 404", async () => {
    await request(app).post("/api/checkin/review").send({ date: "2025-01-01" }).expect(404);
  });

});

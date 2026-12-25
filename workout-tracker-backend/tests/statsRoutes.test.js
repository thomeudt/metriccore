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

describe('statsRoutes', () => {
  let db;
  let app;

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../config/auth.js', () => ({
      requireUser: async (req, res) => ({ userId: 1, email: 's@test' }),
    }));

    db = new sqlite3.Database(':memory:');
    await runAsync(db, `CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, data TEXT)`);

    await runAsync(db, `INSERT INTO actuals (user_id, date, data) VALUES (1, '2025-01-01', ?)` , [JSON.stringify({ morning_weight_kg: 80 })]);
    await runAsync(db, `INSERT INTO actuals (user_id, date, data) VALUES (1, '2025-01-05', ?)` , [JSON.stringify({ morning_weight_kg: 79 })]);

    const createStatsRouter = require('../routes/statsRoutes');
    const router = createStatsRouter(db);
    app = express();
    app.use(express.json());
    app.use(router);
  });

  afterEach(() => db.close());

  test('GET /api/weight/series returns points', async () => {
    const res = await request(app).get('/api/weight/series').query({ end: '2025-01-05', days: '7' }).expect(200);
    expect(res.body).toHaveProperty('points');
    expect(Array.isArray(res.body.points)).toBe(true);
  });
});

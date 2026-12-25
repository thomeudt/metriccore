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

describe('nutritionRoutes', () => {
  let db;
  let app;
  const previousKey = process.env.OPENAI_API_KEY;

  beforeEach(async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    jest.resetModules();
    jest.doMock('../config/auth.js', () => ({
      requireUser: async (req, res) => ({ userId: 1, email: 'n@test' }),
    }));

    jest.doMock('../nutrition/nutritionEstimateLLM', () => ({
      estimateNutritionTotalsLLM: async () => ({ P: 50, C: 100, F: 30, kcal: 1200 }),
    }));

    db = new sqlite3.Database(':memory:');
    await runAsync(db, `CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, data TEXT)`);

    // insert 3 days with nutrition totals
    await runAsync(db, `INSERT INTO actuals (user_id, date, data) VALUES (1, '2025-01-01', ?)` , [JSON.stringify({ nutrition: { totals_P_g: 100, totals_C_g: 200, totals_F_g: 50, totals_kcal: 2000 } })]);
    await runAsync(db, `INSERT INTO actuals (user_id, date, data) VALUES (1, '2025-01-02', ?)` , [JSON.stringify({ nutrition: { totals_P_g: 80, totals_C_g: 160, totals_F_g: 40 } })]);

    const createNutritionRouter = require('../routes/nutritionRoutes');
    const router = createNutritionRouter(db);
    app = express();
    app.use(express.json());
    app.use(router);
  });

  afterEach(() => {
    db.close();
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  });

  test('GET /api/nutrition/summary returns summary', async () => {
    const res = await request(app).get('/api/nutrition/summary').query({ date: '2025-01-02' }).expect(200);
    expect(res.body).toHaveProperty('date', '2025-01-02');
    expect(res.body).toHaveProperty('targets');
    expect(res.body).toHaveProperty('today');
  });

  test('POST /api/nutrition/estimate returns estimate', async () => {
    const body = { nutrition: { breakfast_desc: 'eggs', lunch_desc: 'rice' } };
    const res = await request(app).post('/api/nutrition/estimate').send(body).expect(200);
    expect(res.body).toHaveProperty('estimate');
  });

  test('reports unavailability and returns 503 without an API key', async () => {
    delete process.env.OPENAI_API_KEY;
    await request(app).get('/api/nutrition/estimate/config').expect(200, { available: false });
    const res = await request(app).post('/api/nutrition/estimate')
      .send({ nutrition: { breakfast_desc: 'eggs' } }).expect(503);
    expect(res.body.error).toMatch(/not configured/);
    process.env.OPENAI_API_KEY = 'test-key';
    await request(app).get('/api/nutrition/estimate/config').expect(200, { available: true });
  });
});

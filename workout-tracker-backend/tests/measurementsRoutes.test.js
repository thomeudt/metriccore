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

describe('measurementsRoutes', () => {
  let db;
  let app;

  beforeEach(async () => {
    jest.resetModules();
    jest.doMock('../config/auth.js', () => ({
      requireUser: async (req, res) => req.get('x-deny-auth')
        ? (res.sendStatus(401), null)
        : ({ userId: Number(req.get('x-user') || 1), email: 't@test' }),
    }));

    db = new sqlite3.Database(':memory:');
    await runAsync(db, `CREATE TABLE measurements (
      id INTEGER PRIMARY KEY,
      user_id INTEGER,
      date TEXT,
      weight_kg REAL,
      shoulders_cm REAL,
      waist_narrow_cm REAL,
      navel_cm REAL,
      arm_l_unflexed_cm REAL,
      arm_r_unflexed_cm REAL,
      arm_l_flexed_cm REAL,
      arm_r_flexed_cm REAL,
      quad_l_15_cm REAL,
      quad_r_15_cm REAL,
      quad_l_50_cm REAL,
      quad_r_50_cm REAL,
      calf_l_cm REAL,
      calf_r_cm REAL,
      notes TEXT,
      updated_at TEXT,
    UNIQUE(user_id, date)
  )`);

    await runAsync(db, `INSERT INTO measurements (user_id, date, weight_kg, waist_narrow_cm, navel_cm) VALUES (1, '2025-01-01', 80, 90, 95)`);
    await runAsync(db, `INSERT INTO measurements (user_id, date, weight_kg, waist_narrow_cm, navel_cm) VALUES (1, '2024-12-01', 81, 91, 96)`);

    const createMeasurementsRouter = require('../routes/measurementsRoutes');
    const router = createMeasurementsRouter(db);
    app = express();
    app.use(express.json());
    app.use(router);
  });

  afterEach(() => db.close());

  test('GET /api/measurements?date returns item', async () => {
    const res = await request(app).get('/api/measurements').query({ date: '2025-01-01' }).expect(200);
    expect(res.body).toHaveProperty('item');
    expect(res.body.item).toHaveProperty('date', '2025-01-01');
  });

  test('GET /api/measurements returns list', async () => {
    const res = await request(app).get('/api/measurements').expect(200);
    expect(res.body).toHaveProperty('items');
    expect(Array.isArray(res.body.items)).toBe(true);
  });

  test('POST /api/measurements inserts or updates and returns ok', async () => {
    const payload = { date: '2025-02-01', weight_kg: 79 };
    const res = await request(app).post('/api/measurements').send(payload).expect(200);
    expect(res.body).toHaveProperty('ok', true);

    const rows = await allAsync(db, `SELECT * FROM measurements WHERE date = ?`, ['2025-02-01']);
    expect(rows.length).toBe(1);
  });

  test('validates measurements and preserves unchanged historical values', async () => {
    await request(app).post('/api/measurements').send({ date: '2025-02-30', weight_kg: 80 }).expect(400);
    await request(app).post('/api/measurements').send({ date: '2025-02-01', weight_kg: -1 }).expect(400);
    await request(app).post('/api/measurements').send({ date: '2025-02-01', weight_kg: '', navel_cm: 0 }).expect(200);
    await runAsync(db, `UPDATE measurements SET weight_kg = -4 WHERE user_id = 1 AND date = '2025-01-01'`);
    await request(app).post('/api/measurements').send({ date: '2025-01-01', weight_kg: -4, notes: 'kept' }).expect(200);
    await request(app).post('/api/measurements').send({ date: '2025-01-01', weight_kg: -5 }).expect(400);
    const rows = await allAsync(db, `SELECT weight_kg, notes FROM measurements WHERE user_id = 1 AND date = '2025-01-01'`);
    expect(rows[0]).toEqual({ weight_kg: -4, notes: 'kept' });
    await runAsync(db, `INSERT INTO measurements (user_id, date, weight_kg) VALUES (1, 'legacy-date', 80)`);
    await request(app).post('/api/measurements').send({ date: 'legacy-date', weight_kg: 80, notes: 'edited' }).expect(200);
    const legacy = await allAsync(db, `SELECT notes FROM measurements WHERE user_id = 1 AND date = 'legacy-date'`);
    expect(legacy[0].notes).toBe('edited');
  });

  test('DELETE removes only the signed-in user measurement', async () => {
    const url = '/api/measurements/2025-01-01';
    await request(app).delete(url).set('x-deny-auth', '1').expect(401);
    await request(app).delete('/api/measurements/2025-02-30').expect(400);
    await request(app).delete(url).set('x-user', '2').expect(404);
    expect(await allAsync(db, 'SELECT id FROM measurements WHERE date = ?', ['2025-01-01'])).toHaveLength(1);
    await request(app).delete(url).expect(200, { ok: true });
    await request(app).delete(url).expect(404);
  });
});

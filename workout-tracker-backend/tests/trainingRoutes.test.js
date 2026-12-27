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

describe('trainingRoutes', () => {
  let db;
  let app;

  beforeEach(async () => {
    jest.resetModules();

    jest.doMock('../config/auth.js', () => ({
      requireUser: async (req, res) => req.get('x-deny-auth')
        ? (res.sendStatus(401), null)
        : ({ userId: 1, email: 'test@example.com' }),
    }));

    jest.doMock('../services/trainingPlanContext', () => ({
      safeParseJson: JSON.parse,
      buildPlanContextForUserAndDate: () => null,
      phaseProgress: jest.requireActual('../services/trainingPlanContext').phaseProgress,
      buildDashboardPlanFields: jest.requireActual('../services/trainingPlanContext').buildDashboardPlanFields,
    }));

    jest.doMock('../config/plans', () => ({
      getUserPlanVariant: async () => null,
      getPlanVariants: () => ({ p1: { id: 'p1', label: 'P1', description: '' } }),
      getAvailablePlans: async () => new Map([['p1', { id: 'p1', label: 'P1', description: '' }]]),
      getUserSettings: async () => ({ plan_id: 'p1' }),
      upsertUserPlan: async () => {},
      loadAllPlans: () => {},
    }));

    db = new sqlite3.Database(':memory:');
    await runAsync(db, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, data TEXT)");

    const createTrainingRouter = require('../routes/trainingRoutes');
    const router = createTrainingRouter(db);

    app = express();
    app.use(express.json());
    app.use(router);
  });

  afterEach(() => db.close());

  test('removed coach endpoints are not available', async () => {
    await request(app).post('/api/coach/chat').send({ message: 'hello' }).expect(404);
    await request(app).get('/api/coach/chat/history').expect(404);
    await request(app).post('/api/coach/day-plan').send({ targetDate: '2025-01-01' }).expect(404);
  });

  test('GET /api/coach/plans returns list', async () => {
    const res = await request(app).get('/api/coach/plans').expect(200);
    expect(res.body).toHaveProperty('plans');
    expect(Array.isArray(res.body.plans)).toBe(true);
  });

  test('dashboard keeps its existing response shape when no plan is selected', async () => {
    const response = await request(app).get('/api/training/dashboard?date=2026-01-01').expect(200);
    expect(response.body).toEqual({
      plan_id: null,
      masterplan_version: null,
      strategy: '',
      date: '2026-01-01',
      snapshot: { latest_date: null, latest_weight_kg: null, latest_stress: null, ftp_target: null },
      macro_phase: null,
      macro_phase_progress: null,
      macrocycle: [],
      milestones: [],
      cycle_goal: null,
      long_term_weight_goal_kg: null,
      body_comp_goal: null,
      training_day: null,
      nutrition: null,
      logging_rules: null,
      performance_goals: null,
      override: null,
    });
  });

  test('mixed dashboard reads the latest v2 observations without changing the legacy contract', async () => {
    await runAsync(db, "INSERT INTO actuals (user_id, date, data) VALUES ('1', '2025-01-01', ?)",
      [JSON.stringify({ morning_weight_kg: 80 })]);
    await runAsync(db, "CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
    await runAsync(db, "INSERT INTO session_v2_days VALUES ('1', 'actual', '2025-01-02', ?, 1)",
      [JSON.stringify({ version: 'DAILY_ACTUALS v2', date: '2025-01-02', sessions: [],
        observations: { morning_weight_kg: 78, stress: 'low' } })]);
    await request(app).get('/api/training/dashboard?date=2025-01-02').expect(409);
    const response = await request(app).get('/api/training/dashboard?date=2025-01-02&include_sessions_v2=1').expect(200);
    expect(response.body.snapshot).toMatchObject({ latest_date: '2025-01-02', latest_weight_kg: 78, latest_stress: 'low' });
  });

  test('summarizes mixed sessions separately and exposes incomplete measurements', async () => {
    await runAsync(db, "INSERT INTO actuals (user_id, date, data) VALUES ('1', '2025-01-01', ?)", [
      JSON.stringify({ ride: { done: true, duration_min: 60, NP_W: 160, RPE: 0 },
        gym: { done: true, sets: [{ reps: 8 }, { reps: 0 }] } }),
    ]);
    await runAsync(db, "CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT, revision INTEGER)");
    const data = { version: 'DAILY_ACTUALS v2', date: '2025-01-02', sessions: [
      { session_id: 'bike1', sport: 'cycling', duration_min: 45, measured: { NP_W: 200, RPE: 7 }, sets: [] },
      { session_id: 'bike2', sport: 'cycling', measured: { NP_W: '100', HR_drift_pct: 1, HF_drift_pct: 2 }, sets: [] },
      { session_id: 'gym', sport: 'strength', sets: [{ set_id: 's1', recorded_name: 'Presse', reps: 10 },
        { set_id: 's2', recorded_name: 'Presse', reps: null }] },
      { session_id: 'other', sport: 'other', sets: [] },
    ] };
    await runAsync(db, "INSERT INTO session_v2_days VALUES ('1', 'actual', '2025-01-02', ?, 1)", [JSON.stringify(data)]);
    await runAsync(db, "INSERT INTO session_v2_days VALUES ('2', 'actual', '2025-01-03', ?, 1)",
      [JSON.stringify({ version: 'DAILY_ACTUALS v2', date: '2025-01-03', sessions: [] })]);
    const response = await request(app).get('/api/training/session-summary?end=2025-01-03').expect(200);
    expect(response.body.week).toMatchObject({
      rides: 3, known_duration_min: 105, duration_count: 2,
      np_w: { average: 180, count: 2 }, drift_pct: { average: null, count: 0 }, rpe: { average: 7, count: 1 },
      strength_sessions: 2, recorded_sets: 2, sets_with_unknown_reps: 2, unclassified_sessions: 1,
    });
    expect(response.body.month).toMatchObject({ rides: 3, recorded_sets: 2 });
    await request(app).get('/api/training/session-summary?end=2025-02-30').expect(400);
  });

  test('projects only current user-scoped confirmed occurrence mappings for mixed history', async () => {
    const crypto = require('node:crypto');
    const { version } = require('../services/actuals');
    await runAsync(db, "ALTER TABLE actuals ADD COLUMN mutation_revision INTEGER NOT NULL DEFAULT 0");
    await runAsync(db, "CREATE TABLE personal_exercises (user_id TEXT, id TEXT, exercise_id TEXT, variant_id TEXT)");
    await runAsync(db, "CREATE TABLE exercise_occurrence_mappings (user_id TEXT, source TEXT, record_id TEXT, source_version TEXT, location TEXT, personal_id TEXT)");
    await runAsync(db, "CREATE TABLE session_v2_days (user_id TEXT, kind TEXT, date TEXT, data TEXT)");
    const data = JSON.stringify({ gym: { done: true, sets: [{ exercise: 'Old row', reps: 8, load: 40 }] } });
    await runAsync(db, "INSERT INTO actuals VALUES (7, '1', '2025-01-01', ?, 3)", [data]);
    await runAsync(db, "INSERT INTO session_v2_days VALUES ('1', 'actual', '2025-01-02', '{}')");
    await runAsync(db, "INSERT INTO personal_exercises VALUES ('1', 'p1', 'row', NULL), ('2', 'p2', 'row', NULL)");
    const hash = crypto.createHash('sha256').update(JSON.stringify(['7', '2025-01-01', data, 3])).digest('hex');
    await runAsync(db, "INSERT INTO exercise_occurrence_mappings VALUES ('1', 'actuals', '7', ?, '/gym/sets/0/exercise', 'p1'), ('1', 'actuals', '7', ?, '/gym/sets/1/exercise', 'p1'), ('1', 'actuals', '7', ?, '/gym/sets/0/exercise#0:3', 'p1'), ('2', 'actuals', '7', ?, '/gym/sets/0/exercise', 'p2')",
      [hash, 'stale', hash, hash]);
    const response = await request(app).get('/api/training/strength-progression/mappings').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ available: true, omitted: 2, mappings: [{
      legacy_id: '7', revision: version({ id: 7, date: '2025-01-01', data, mutation_revision: 3 }),
      location: '/gym/sets/0/exercise', personal_exercise_id: 'p1', exercise_id: 'row', variant_id: null,
    }] });
    await request(app).get('/api/training/strength-progression/mappings').set('x-deny-auth', '1').expect(401);
    await runAsync(db, "UPDATE actuals SET data = ? WHERE id = 7", [JSON.stringify({ gym: { done: true, sets: [] } })]);
    expect((await request(app).get('/api/training/strength-progression/mappings').expect(200)).body.mappings).toEqual([]);
  });

  test('reports unavailable progression mapping storage', async () => {
    const response = await request(app).get('/api/training/strength-progression/mappings').expect(200);
    expect(response.body).toEqual({ available: false, mappings: [] });
  });

  test('dashboard falls back to today when the date parameter is repeated', async () => {
    const response = await request(app)
      .get('/api/training/dashboard?date=2026-01-01&date=2026-02-01').expect(200);
    expect(response.body.date).toBe(new Date().toISOString().slice(0, 10));
  });

  test('GET /api/coach/plan/selection returns plan_id', async () => {
    const res = await request(app).get('/api/coach/plan/selection').expect(200);
    expect(res.body).toHaveProperty('plan_id', 'p1');
  });

  test('POST /api/coach/plan/selection updates plan', async () => {
    const res = await request(app).post('/api/coach/plan/selection').send({ plan_id: 'p1' }).expect(200);
    expect(res.body).toHaveProperty('plan_id', 'p1');
  });

  test.each([
    ['get', '/dashboard?date=2026-01-01', null],
    ['get', '/plans', null],
    ['post', '/plans/reload', null],
    ['get', '/plan/selection', null],
    ['post', '/plan/selection', { plan_id: 'p1' }],
  ])('training%s matches legacy path %s, including unauthorized requests', async (method, suffix, body) => {
    const oldRequest = request(app)[method]('/api/coach' + suffix);
    const newRequest = request(app)[method]('/api/training' + suffix);
    if (body) { oldRequest.send(body); newRequest.send(body); }
    const oldResponse = await oldRequest.expect(200);
    const newResponse = await newRequest.expect(200);
    expect(newResponse.body).toEqual(oldResponse.body);
    await request(app)[method]('/api/coach' + suffix).set('x-deny-auth', '1').expect(401);
    await request(app)[method]('/api/training' + suffix).set('x-deny-auth', '1').expect(401);
  });
});

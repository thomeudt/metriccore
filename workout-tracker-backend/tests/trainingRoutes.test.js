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

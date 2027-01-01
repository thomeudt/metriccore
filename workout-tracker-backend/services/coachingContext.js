const { getUserPlanVariantReadOnly } = require("../config/plans");
const { buildPlanContextForUserAndDate, phaseProgress, parsePhaseRange } = require("./trainingPlanContext");
const { validDate } = require("./isoDate");
const { transaction } = require("./dailyPlanStore");
const { assertNoMisfiled } = require("./sessionVersionGuard");
const { validateSessionDay } = require("../schemas/sessionV2");
const { mixedTrainingSummary, classifySport } = require("./mixedTrainingSummary");
const { initialize: initializeHealth, coachingSummary } = require("./healthObservationStore");

const all = (db, sql, args = []) => new Promise((resolve, reject) =>
  db.all(sql, args, (error, rows) => error ? reject(error) : resolve(rows)));
const object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const text = (value) => typeof value === "string" && value.trim() ? value.slice(0, 500) : null;
const number = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
const boundedNumber = (value, min, max = Infinity) => {
  const parsed = number(value);
  return parsed !== null && parsed >= min && parsed <= max ? parsed : null;
};
const addDays = (date, days) => {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
};
const daysBetween = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
const weekStart = (date) => {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
};

function planSummary(plan, revision) {
  const gym = object(plan.gym), ride = object(plan.ride), nutrition = object(plan.nutrition);
  const targets = Array.isArray(gym.targets) ? gym.targets : [];
  return {
    date: plan.date, revision, status: plan.status ?? null,
    gym: { planned: gym.planned ?? null, session_type: text(gym.session_type),
      start_time: text(gym.start_time), targets: targets.slice(0, 30).map((value) => {
        const target = object(value);
        return { exercise: text(target.exercise), sets: text(target.sets), load: text(target.load),
          rir: text(target.RIR), tempo: text(target.tempo) };
      }), targets_truncated: targets.length > 30 },
    ride: { planned: ride.planned ?? null, type: text(ride.type), window: text(ride.window), targets: ride.targets ?? null },
    nutrition_targets: nutrition.day_targets ?? null, supplements: plan.supps ?? null,
    notes: text(plan.plan_notes),
  };
}

function latest(rows, date, select) {
  for (const row of rows) {
    const value = select(row.data);
    if (value !== null && value !== undefined && value !== "") {
      return { value, date: row.date, age_days: daysBetween(row.date, date), record_id: row.id,
        ...(row.source === "v2" ? { source: "session_v2" } : {}) };
    }
  }
  return null;
}

function workingSet(item) {
  const set = object(item), reps = number(set.reps), load = number(set.load);
  if (reps === null || reps <= 0 || load === null || load < 0) return null;
  const personalId = text(set.personal_exercise_id), exerciseId = text(set.exercise_id), variantId = text(set.variant_id);
  return { exercise: text(set.exercise), reps, load_kg: load, rir: number(set.RIR) ?? text(set.RIR),
    ...(personalId ? { personal_exercise_id: personalId } : {}),
    ...(exerciseId ? { exercise_id: exerciseId } : {}),
    ...(variantId ? { variant_id: variantId } : {}) };
}

function exerciseKey(set) {
  if (set.personal_exercise_id) return JSON.stringify(["personal", set.personal_exercise_id, set.exercise_id ?? null, set.variant_id ?? null]);
  if (set.exercise_id) return JSON.stringify(["definition", set.exercise_id, set.variant_id ?? null]);
  return set.exercise ? JSON.stringify(["legacy", set.exercise]) : null;
}

function hasRideObservation(row) {
  const ride = object(row.data.ride);
  return ride.done === true || ["duration_min", "NP_W", "avg_HR", "RPE", "HR_drift_pct", "HF_drift_pct"]
    .some((field) => ride[field] != null && ride[field] !== "" && ride[field] !== 0);
}

function strength(rows, date, from, excludedDates) {
  const sessions = rows.flatMap((row) => {
    const gym = object(row.data.gym);
    if (gym.done !== true) return [];
    const sets = Array.isArray(gym.sets) ? gym.sets : null;
    const completed = sets?.map(workingSet).filter(Boolean) ?? [];
    return [{
      id: row.id, date: row.date, session_type: text(gym.session_type),
      completed_sets: sets ? completed.length : null,
      working_sets: null,
      incomplete_sets: sets ? sets.length - completed.length : null,
      sets: completed.slice(0, 50),
      sets_truncated: completed.length > 50,
    }];
  });
  const weekly = new Map();
  const weeklyIdentities = new Map();
  for (const session of sessions) {
    const start = weekStart(session.date);
    const item = weekly.get(start) || { week_start: start, recorded_sessions: 0, completed_sets: 0, working_sets: null, incomplete_sessions: 0, exercises: Object.create(null) };
    const identities = weeklyIdentities.get(start) || new Map();
    item.recorded_sessions++;
    if (session.completed_sets === null || session.incomplete_sets > 0 || session.sets_truncated ||
        session.sets.some((set) => !set.exercise)) item.incomplete_sessions++;
    item.completed_sets += session.completed_sets ?? 0;
    for (const set of session.sets) {
      if (set.exercise) {
        item.exercises[set.exercise] = (item.exercises[set.exercise] || 0) + 1;
        const keys = identities.get(set.exercise) || new Set();
        keys.add(exerciseKey(set));
        identities.set(set.exercise, keys);
      }
    }
    weekly.set(start, item);
    weeklyIdentities.set(start, identities);
  }
  return {
    latest_session_date: sessions[0]?.date ?? null,
    days_since_latest: sessions[0] ? daysBetween(sessions[0].date, date) : null,
    recent_sessions: sessions.slice(0, 10).map((session, index) => {
      const previous = session.session_type
        ? sessions.slice(index + 1).find((candidate) => candidate.session_type === session.session_type)
        : null;
      const progression = previous && !session.sets_truncated && !previous.sets_truncated
        ? [...new Set(session.sets.filter((set) => !set.exercise_id || set.personal_exercise_id).map(exerciseKey).filter(Boolean))]
        .flatMap((key) => {
          const current = session.sets.filter((set) => exerciseKey(set) === key).at(-1);
          const prior = previous.sets.filter((set) => exerciseKey(set) === key).at(-1);
          return prior ? [{ exercise: current.exercise,
            ...(current.personal_exercise_id ? { personal_exercise_id: current.personal_exercise_id } : {}),
            latest: { reps: current.reps, load_kg: current.load_kg },
            previous: { reps: prior.reps, load_kg: prior.load_kg },
            reps_delta: current.reps - prior.reps, load_delta_kg: current.load_kg - prior.load_kg }] : [];
        }) : [];
      return { ...session, previous_comparable: previous
        ? { id: previous.id, date: previous.date, days_between: daysBetween(previous.date, session.date) }
        : null, progression };
    }),
    sessions_truncated: sessions.length > 10,
    weekly: [...weekly.values()].map((item) => {
      const end = addDays(item.week_start, 6);
      const excluded = new Set(excludedDates.filter((day) => day >= item.week_start && day <= end)).size;
      const ambiguous = [...weeklyIdentities.get(item.week_start)].filter(([, keys]) => keys.size > 1).map(([name]) => name);
      for (const name of ambiguous) delete item.exercises[name];
      return {
        ...item, coverage_from: item.week_start < from ? from : item.week_start,
        coverage_to: end > date ? date : end, excluded_ambiguous_dates: excluded,
        exercise_counts_complete: item.incomplete_sessions === 0 && excluded === 0 && ambiguous.length === 0,
      };
    }),
  };
}

function strategy(plan, date, end) {
  if (!plan) return { plan_id: null, revision: null, snapshot_created_at: null, template: null,
    text: null, phase: null, targets: { ftp_w: null, weight_kg: null, body_comp: null }, priorities: null, constraints: null,
    milestones: [], competitions: [], overrides: [], weekly_expectations: [] };
  const data = object(plan.data), training = object(data.training), goals = object(data.goals);
  const template = object(data.meta).template === true;
  const neutralTemplate = template && (plan.version == null || plan.version <= 1);
  const context = buildPlanContextForUserAndDate(plan, date);
  const phase = object(context?.macro_phase);
  const phaseRange = parsePhaseRange(context?.macro_phase);
  const events = (items, includeTargets = false) => (Array.isArray(items) ? items : []).filter((item) =>
    validDate(item?.date) && item.date >= date).sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 10).map((item) => ({ date: item.date, label: text(item.label ?? item.name), sport: text(item.sport),
      ...(includeTargets ? { targets: item.targets ?? null } : {}) }));
  const overrides = (Array.isArray(training.microcycle_overrides) ? training.microcycle_overrides : [])
    .filter((item) => validDate(item?.start_date) && validDate(item?.end_date) &&
      item.start_date <= end && item.end_date >= date)
    .slice(0, 20).map((item) => ({
      id: text(item.override_id), type: text(item.type), start_date: item.start_date,
      end_date: item.end_date, notes: text(item.notes), constraints: item.constraints ?? null,
    }));
  const weekly = [];
  for (let day = date; day <= end; day = addDays(day, 1)) {
    const item = buildPlanContextForUserAndDate(plan, day)?.training_day;
    weekly.push({ date: day, source: "weekly_template", suggestion: item?.template ?? null });
  }
  return {
    plan_id: plan.id ?? null, revision: plan.version ?? null, snapshot_created_at: plan.created_at ?? null,
    template, text: text(data.strategy),
    phase: context?.macro_phase ? {
      id: text(phase.phase_id), name: text(phase.name), start_date: phaseRange?.start ?? null,
      end_date: phaseRange?.end ?? null, focus: Array.isArray(phase.focus) ? phase.focus.map(text).filter(Boolean).slice(0, 20) : [],
      progress: validDate(phaseRange?.start) && validDate(phaseRange?.end)
        ? phaseProgress({ start_date: phaseRange.start, end_date: phaseRange.end }, date) : null,
    } : null,
    targets: { ftp_w: neutralTemplate ? null : number(context?.ftp_target),
      weight_kg: neutralTemplate ? null : number(context?.long_term_weight_goal_kg ?? context?.body_comp_goal?.target_weight_kg),
      body_comp: neutralTemplate ? null : (context?.body_comp_goal ?? null) },
    priorities: neutralTemplate ? null : (object(object(goals.performance).gym).priority_muscle_groups ?? null),
    constraints: neutralTemplate ? null : (data.constraints ?? null),
    milestones: neutralTemplate ? [] : events(goals.milestones, true),
    competitions: neutralTemplate ? [] : events(object(goals.performance).competitions),
    overrides, weekly_expectations: weekly,
  };
}

async function buildCoachingContext(db, userId, date, historyDays, planningDays, includeActuals, includeHealth = false, timezone = "UTC") {
  const from = addDays(date, 1 - historyDays), end = addDays(date, planningDays - 1);
  if (includeHealth && includeActuals) await initializeHealth(db);
  return transaction(db, async (conn) => {
    await assertNoMisfiled(conn, all, userId, "plan", from, end);
    if (includeActuals) await assertNoMisfiled(conn, all, userId, "actual", from, date);
    return buildLegacyCoachingContext(conn, userId, date, from, end, includeActuals, includeHealth, timezone);
  }, "DEFERRED");
}

async function buildLegacyCoachingContext(db, userId, date, from, end, includeActuals, includeHealth = false, timezone = "UTC") {
  const tables = new Set((await all(db, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
  const [plan, rawActuals, rawPlans, ftpRows, measurementRows, rawV2] = await Promise.all([
    getUserPlanVariantReadOnly(db, userId),
    includeActuals ? all(db, "SELECT id, date, data FROM actuals WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, id DESC LIMIT 2001", [userId, from, date]) : [],
    tables.has("daily_plans") ? all(db, "SELECT date, data, revision FROM daily_plans WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date", [userId, from, end]) : [],
    tables.has("planner_ftp") ? all(db, "SELECT reference_ftp, working_ftp, updated_at FROM planner_ftp WHERE user_id = ?", [userId]) : [],
    includeActuals && tables.has("measurements") ? all(db, "SELECT id, date, weight_kg FROM measurements WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC, id DESC LIMIT 501", [userId, from, date]) : [],
    tables.has("session_v2_days") ? all(db, `SELECT kind, date, data, revision FROM session_v2_days
      WHERE user_id = ? AND date >= ? AND ((kind = 'plan' AND date <= ?) OR (kind = 'actual' AND date <= ? AND ? = 1))
      ORDER BY date DESC`, [userId, from, end, date, includeActuals ? 1 : 0]) : [],
  ]);
  if (rawV2.length > 2000 || rawV2.reduce((sum, row) => sum + Buffer.byteLength(row.data), 0) > 20 * 1024 * 1024) {
    throw Object.assign(new Error("Too many session records; reduce the requested range."), { status: 413 });
  }
  const v2 = rawV2.map((row) => {
    let data;
    try { data = JSON.parse(row.data); } catch { data = null; }
    if (!data || !validateSessionDay(row.kind, data) || data.date !== row.date) {
      throw Object.assign(new Error("Stored session data is incompatible; review it before using coaching context."),
        { status: 409, code: "SESSION_V2_INVALID" });
    }
    return { ...row, data };
  });
  const v2Plans = v2.filter((row) => row.kind === "plan");
  const v2Actuals = v2.filter((row) => row.kind === "actual");
  for (const days of [v2Plans, v2Actuals]) {
    const ids = new Set(), providers = new Set();
    for (const row of days) for (const session of row.data.sessions) {
      const provider = session.provider_activity;
      const providerKey = provider && JSON.stringify([provider.provider, provider.account_id, provider.external_id]);
      if (ids.has(session.session_id) || (providerKey && providers.has(providerKey))) {
        throw Object.assign(new Error("Duplicate session or provider identity in the requested range."),
          { status: 409, code: "SESSION_V2_AMBIGUOUS_IDENTITY" });
      }
      ids.add(session.session_id);
      if (providerKey) providers.add(providerKey);
    }
  }
  if (v2Plans.some((row) => rawPlans.some((legacy) => legacy.date === row.date))) {
    throw Object.assign(new Error("Both legacy and v2 plans exist for the same date."),
      { status: 409, code: "AMBIGUOUS_PLAN_DATE" });
  }
  if (rawActuals.length > 2000) throw Object.assign(new Error("Too many records; reduce history_days."), { status: 413 });
  const dates = new Map();
  for (const row of [...rawActuals, ...v2Actuals]) dates.set(row.date, (dates.get(row.date) ?? 0) + 1);
  const duplicates = [...dates.entries()].filter(([, count]) => count > 1).map(([day, count]) => ({ date: day, count }));
  const invalidRecords = [];
  const rows = [];
  for (const row of rawActuals) {
    try {
      if (!validDate(row.date)) throw new Error("invalid date");
      const data = JSON.parse(row.data);
      if (!data || typeof data !== "object" || Array.isArray(data) || (data.date !== undefined && data.date !== row.date)) throw new Error("invalid record");
      if (dates.get(row.date) === 1) rows.push({ ...row, data, source: "legacy" });
    } catch { invalidRecords.push({ id: row.id, date: row.date }); }
  }
  for (const row of v2Actuals) {
    if (dates.get(row.date) === 1) rows.push({ ...row, id: null, source: "v2", data: object(row.data.observations) });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  const plans = [];
  for (const row of rawPlans) {
    try {
      const planData = JSON.parse(row.data);
      if (!planData || typeof planData !== "object" || planData.date !== row.date) throw new Error("invalid plan");
      plans.push(planSummary(planData, row.revision));
    } catch { invalidRecords.push({ date: row.date, source: "daily_plan" }); }
  }
  for (const row of v2Plans) {
    plans.push({
      date: row.date, revision: row.revision, version: "DAY_PLAN v2", status: row.data.status,
      strategy_ref: row.data.strategy_ref ?? null,
      sessions: row.data.sessions.map((session) => ({
        session_id: session.session_id, sport: session.sport, start_time: session.start_time ?? null,
        duration_min: session.duration_min ?? null, objective: session.objective ?? null,
        priority: session.priority ?? null, intensity: session.intensity ?? null,
        rationale: session.rationale ?? null, constraints: session.constraints ?? null,
        workout_link: session.workout_link ?? null,
        exercises: session.exercises.slice(0, 30).map((exercise) => ({
          exercise_id: exercise.exercise_id ?? null, variant_id: exercise.variant_id ?? null,
          personal_exercise_id: exercise.personal_exercise_id ?? null,
          recorded_name: exercise.recorded_name, sets: exercise.sets.slice(0, 30),
          sets_truncated: exercise.sets.length > 30,
        })),
        exercise_count: session.exercises.length, exercises_truncated: session.exercises.length > 30,
      })),
      gym: null, ride: null, nutrition_targets: object(row.data.nutrition).day_targets ?? null,
      supplements: row.data.supplements ?? null, notes: text(row.data.notes),
    });
  }
  plans.sort((a, b) => a.date.localeCompare(b.date));
  const actualSessions = v2Actuals.filter((row) => dates.get(row.date) === 1).flatMap((row) =>
    row.data.sessions.map((session) => ({
      date: row.date, session_id: session.session_id, sport: session.sport,
      planned_session_id: session.planned_session_id ?? null,
      provider_activity: session.provider_activity ?? null, started_at: session.started_at ?? null,
      provenance: session.provenance ?? null, notes: text(session.notes),
      duration_min: session.duration_min ?? null, measured: {
        np_w: boundedNumber(session.measured?.NP_W, 0),
        avg_hr: boundedNumber(session.measured?.avg_HR, 0),
        rpe: boundedNumber(session.measured?.RPE, 0, 10),
        distance_km: boundedNumber(session.measured?.distance_km, 0),
        decoupling_pct: session.measured?.HR_drift_pct != null && session.measured?.HF_drift_pct != null &&
          session.measured.HR_drift_pct !== session.measured.HF_drift_pct ? null :
          number(session.measured?.HR_drift_pct ?? session.measured?.HF_drift_pct),
      },
      sets: session.sets.slice(0, 50), sets_count: session.sets.length,
      sets_truncated: session.sets.length > 50,
    })));
  const actualByPlan = new Map();
  for (const session of actualSessions) {
    if (!session.planned_session_id) continue;
    const linked = actualByPlan.get(session.planned_session_id) ?? [];
    linked.push({ date: session.date, session_id: session.session_id });
    actualByPlan.set(session.planned_session_id, linked);
  }
  const observation = (field) => latest(rows, date, (data) => text(object(data.morning_check)[field]));
  const invalidObservations = [];
  for (const row of rows) {
    const ride = row.source === "legacy" ? object(row.data.ride) : {};
    for (const [field, value, min, max] of [
      ["sleep_h", row.data.sleep_h, 0, 24],
      ["morning_weight_kg", row.data.morning_weight_kg, Number.MIN_VALUE, Infinity],
      ["ride.duration_min", ride.duration_min, 0, Infinity],
      ["ride.NP_W", ride.NP_W, 0, Infinity],
      ["ride.avg_HR", ride.avg_HR, 0, Infinity],
      ["ride.RPE", ride.RPE, 0, 10],
    ]) {
      if (value !== undefined && value !== null && value !== "" && boundedNumber(value, min, max) === null) {
        invalidObservations.push({ date: row.date, record_id: row.id, field,
          ...(row.source === "v2" ? { source: "session_v2" } : {}) });
      }
    }
  }
  for (const row of v2Actuals.filter((entry) => dates.get(entry.date) === 1)) {
    for (const session of row.data.sessions) {
      for (const [field, min, max] of [["NP_W", 0, Infinity], ["avg_HR", 0, Infinity],
        ["RPE", 0, 10], ["distance_km", 0, Infinity],
        ["HR_drift_pct", -Infinity, Infinity], ["HF_drift_pct", -Infinity, Infinity]]) {
        const value = session.measured?.[field];
        if (value != null && boundedNumber(value, min, max) === null) {
          invalidObservations.push({ date: row.date, source: "session_v2", session_id: session.session_id, field });
        }
      }
      if (session.measured?.HR_drift_pct != null && session.measured?.HF_drift_pct != null &&
          session.measured.HR_drift_pct !== session.measured.HF_drift_pct) {
        invalidObservations.push({ date: row.date, source: "session_v2",
          session_id: session.session_id, field: "conflicting_drift_values" });
      }
    }
  }
  for (const row of measurementRows) {
    if (row.weight_kg !== null && row.weight_kg !== undefined &&
        boundedNumber(row.weight_kg, Number.MIN_VALUE) === null) {
      invalidObservations.push({ source: "measurements", date: row.date, record_id: row.id, field: "weight_kg" });
    }
  }
  for (const field of ["reference_ftp", "working_ftp"]) {
    if (ftpRows[0]?.[field] != null && boundedNumber(ftpRows[0][field], Number.MIN_VALUE) === null) {
      invalidObservations.push({ source: "planner_ftp", field });
    }
  }
  const weights = [
    ...rows.flatMap((row) => {
      const value = number(row.data.morning_weight_kg);
      return value !== null && value > 0
        ? [{ date: row.date, value, record_id: row.id, source: row.source === "v2" ? "session_v2" : "actuals" }] : [];
    }),
    ...measurementRows.slice(0, 500).flatMap((row) => {
      const value = number(row.weight_kg);
      return validDate(row.date) && value !== null && value > 0
        ? [{ date: row.date, value, record_id: row.id, source: "measurements" }] : [];
    }),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const readiness = {
    sleep_h: latest(rows, date, (data) => boundedNumber(data.sleep_h, 0, 24)),
    stress: latest(rows, date, (data) => number(data.stress) ?? text(data.stress)),
    energy: observation("energy"), soreness: observation("soreness"), discomfort: observation("discomfort"),
    weight_kg: weights[0] ? { ...weights[0], age_days: daysBetween(weights[0].date, date) } : null,
    recent_weights: includeActuals ? weights.slice(0, 10) : null,
  };
  const summaries = plans.filter((item) => item.date <= date).map((item) => {
    const row = rows.find((entry) => entry.date === item.date && entry.source === "legacy");
    if (item.version === "DAY_PLAN v2") return {
      date: item.date, revision: item.revision, version: item.version,
      sessions: item.sessions.map((session) => ({ session_id: session.session_id,
        linked_actuals: includeActuals ? actualByPlan.get(session.session_id) ?? [] : null })),
    };
    return { date: item.date, revision: item.revision, gym_planned: item.gym.planned,
      ride_planned: item.ride.planned, gym_done: object(row?.data.gym).done ?? null,
      ride_done: object(row?.data.ride).done ?? null, actual_id: row?.id ?? null };
  });
  const upcoming = plans.filter((item) => item.date >= date);
  const missing = [];
  for (let day = date; day <= end; day = addDays(day, 1)) {
    if (!upcoming.some((item) => item.date === day) && !invalidRecords.some((item) => item.source === "daily_plan" && item.date === day)) missing.push(day);
  }
  const rides = rows.filter((row) => row.source === "legacy" && hasRideObservation(row));
  const legacyRows = rows.filter((row) => row.source === "legacy");
  const v2Strength = actualSessions.filter((session) => classifySport(session.sport) === "strength");
  const v2Rides = actualSessions.filter((session) => classifySport(session.sport) === "ride");
  let mixedSummary = null;
  if (includeActuals) {
    const mixed = mixedTrainingSummary([
      ...legacyRows,
      ...v2Actuals.filter((row) => dates.get(row.date) === 1).map((row) => ({ ...row, source: "v2" })),
    ], date);
    for (const item of [mixed.week, mixed.month]) {
      item.coverage_from = item.range.start < from ? from : item.range.start;
      item.incomplete = item.range.start < from ||
        duplicates.some((entry) => entry.date >= item.coverage_from && entry.date <= date) ||
        invalidRecords.some((entry) => entry.id !== undefined && entry.date >= item.coverage_from && entry.date <= date);
    }
    mixedSummary = { ...mixed, coverage_from: from, incomplete: mixed.week.incomplete || mixed.month.incomplete };
  }
  const health = includeHealth && includeActuals
    ? await coachingSummary(db, userId, from, date, timezone)
    : null;
  return {
    as_of: date, history: { from, to: date }, planning_horizon: { from: date, to: end },
    strategy: strategy(plan, date, end), readiness,
    ...(health !== null ? { health } : {}),
    strength: includeActuals ? { ...strength(legacyRows, date, from, [
      ...duplicates.map((item) => item.date),
      ...invalidRecords.filter((item) => item.id !== undefined).map((item) => item.date),
    ]), ...(v2Actuals.length ? { latest_session_date: null, days_since_latest: null } : {}),
    legacy_aggregates_only: v2Actuals.length > 0,
    v2_sessions: v2Strength.slice(0, 50), v2_sessions_truncated: v2Strength.length > 50
    } : { latest_session_date: null, days_since_latest: null, recent_sessions: null, weekly: null,
      v2_sessions: null, v2_sessions_truncated: null },
    cycling: {
      planner_ftp: ftpRows[0] ? {
        reference_ftp: boundedNumber(ftpRows[0].reference_ftp, Number.MIN_VALUE),
        working_ftp: boundedNumber(ftpRows[0].working_ftp, Number.MIN_VALUE),
        updated_at: ftpRows[0].updated_at ?? null,
      } : { reference_ftp: null, working_ftp: null, updated_at: null },
      manual_observations: includeActuals ? rides
        .slice(0, 10).map((row) => {
          const ride = object(row.data.ride);
          return { date: row.date, record_id: row.id, done: ride.done ?? null,
            duration_min: boundedNumber(ride.duration_min, 0), np_w: boundedNumber(ride.NP_W, 0), avg_hr: boundedNumber(ride.avg_HR, 0),
            rpe: boundedNumber(ride.RPE, 0, 10), decoupling_pct: number(ride.HR_drift_pct ?? ride.HF_drift_pct) };
        }) : null,
      v2_sessions: includeActuals ? v2Rides.slice(0, 50) : null,
      v2_sessions_truncated: includeActuals ? v2Rides.length > 50 : null,
    },
    planning: { today: upcoming.find((item) => item.date === date) ?? null,
      upcoming, recent_comparison: summaries, missing_dates: missing,
      actual_sessions_v2: includeActuals ? actualSessions.slice(0, 100) : null,
      actual_sessions_v2_truncated: includeActuals ? actualSessions.length > 100 : null,
      mixed_training_summary: mixedSummary },
    data_quality: { duplicate_dates: includeActuals ? duplicates : null,
      invalid_records: invalidRecords.slice(0, 100), invalid_records_truncated: invalidRecords.length > 100,
      invalid_observations: invalidObservations.slice(0, 100), invalid_observations_truncated: invalidObservations.length > 100,
      manual_observations_truncated: includeActuals
        ? rides.length > 10 : null,
      actuals_excluded_for_historical_reference: !includeActuals,
      history_records: includeActuals ? rawActuals.length : null, usable_records: includeActuals ? rows.length : null,
      measurements_truncated: includeActuals ? measurementRows.length > 500 : null,
      invalid_measurement_dates: includeActuals ? measurementRows.filter((row) => !validDate(row.date)).length : null,
      limitations: [
        "Duplicate dates are excluded from observations and aggregates.",
        "Only explicitly completed gym sessions and sets with positive reps and recorded nonnegative load are counted. The model does not reliably distinguish warm-up from working sets.",
        "Exercise names are not mapped to muscle groups; matching session types requires an exact name.",
        "Progression compares only the last completed logged set for exactly matching exercise and session names, not equivalent effort, and is omitted for truncated sessions.",
        "Counts cover the requested date range only, not necessarily complete calendar weeks.",
        "Strength session and progression aggregates cover legacy gym records only; v2 actual sessions and mixed training summaries are reported separately.",
        "V2 links use explicit session IDs only; linked actual sessions outside the requested history are not shown.",
        "Plan, FTP, and weekly template reflect currently stored data, not a reconstructed historical snapshot.",
        "For historical reference dates, MetricCore actuals and measurements are excluded because their recording or editing times cannot be reliably reconstructed.",
      ] },
  };
}

module.exports = { addDays, buildCoachingContext };

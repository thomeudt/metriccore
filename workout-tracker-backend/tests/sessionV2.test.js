const { validateSessionDay } = require("../schemas/sessionV2");

const plan = {
  version: "DAY_PLAN v2", date: "2026-12-25", status: "planned",
  sessions: [
    { session_id: "am", sport: "strength", exercises: [{
      personal_exercise_id: "machine-a", recorded_name: "Presse",
      sets: [{ type: "working", count: 3, reps: { min: 8, max: 10 },
        load: { value: null, unit: null, convention: "machine-stack", label: "Stack 4" } }],
    }] },
    { session_id: "pm", sport: "strength", exercises: [] },
  ],
};
const actual = {
  version: "DAILY_ACTUALS v2", date: plan.date, sessions: [{
    session_id: "done", sport: "strength", planned_session_id: "am",
    sets: [{ set_id: "set-1", recorded_name: "Presse", reps: null, load: null, type: null }],
    provider_activity: { provider: "intervals", account_id: "account", external_id: "external" },
  }],
};

test("accepts multiple same-sport sessions, rest days and unknown measurements", () => {
  expect(validateSessionDay("plan", plan)).toBe(true);
  expect(validateSessionDay("plan", { ...plan, sessions: [] })).toBe(true);
  expect(validateSessionDay("actual", actual)).toBe(true);
});

test("rejects malformed dates, inverted ranges and duplicated stable identities", () => {
  expect(validateSessionDay("plan", { ...plan, date: "2026-02-30" })).toBe(false);
  expect(validateSessionDay("plan", { ...plan, sessions: [plan.sessions[0], plan.sessions[0]] })).toBe(false);
  const invalidRange = structuredClone(plan);
  invalidRange.sessions[0].exercises[0].sets[0].reps = { min: 10, max: 8 };
  expect(validateSessionDay("plan", invalidRange)).toBe(false);
  const duplicatedSet = structuredClone(actual);
  duplicatedSet.sessions[0].sets.push(duplicatedSet.sessions[0].sets[0]);
  expect(validateSessionDay("actual", duplicatedSet)).toBe(false);
});

test("requires complete provider identity and does not infer a provider or plan link", () => {
  const invalid = structuredClone(actual);
  delete invalid.sessions[0].provider_activity.account_id;
  expect(validateSessionDay("actual", invalid)).toBe(false);
  const unlinked = structuredClone(actual);
  delete unlinked.sessions[0].provider_activity;
  delete unlinked.sessions[0].planned_session_id;
  expect(validateSessionDay("actual", unlinked)).toBe(true);
});

const Ajv = require("ajv");
const { validDate } = require("../services/isoDate");

const id = { type: "string", minLength: 1, maxLength: 160, pattern: "^[A-Za-z0-9._:-]+$" };
const text = { type: ["string", "null"], maxLength: 4000 };
const number = { type: ["number", "null"], minimum: 0 };
const load = {
  type: ["object", "null"], additionalProperties: false,
  properties: { value: number, unit: text, convention: text, label: text },
};
const refs = { exercise_id: { anyOf: [id, { type: "null" }] }, variant_id: { anyOf: [id, { type: "null" }] },
  personal_exercise_id: { anyOf: [id, { type: "null" }] } };
const setType = { type: ["string", "null"], enum: ["warm-up", "working", "top", "backoff", "drop", "rest-pause", null] };
const prescription = {
  type: "object", additionalProperties: false, required: ["type", "count"],
  properties: {
    type: setType, count: { type: "integer", minimum: 1, maximum: 1000 },
    reps: { type: ["object", "null"], additionalProperties: false,
      properties: { min: number, max: number }, required: ["min", "max"] },
    load, rir: number, tempo: text, rest_seconds: number, notes: text, legacy_text: text,
  },
};
const plannedExercise = {
  type: "object", additionalProperties: false, required: ["recorded_name", "sets"],
  properties: {
    ...refs, recorded_name: { type: ["string", "null"], minLength: 1, maxLength: 500 },
    sets: { type: "array", maxItems: 200, items: prescription },
  },
};
const plannedSession = {
  type: "object", additionalProperties: false, required: ["session_id", "sport", "exercises"],
  properties: {
    session_id: id, sport: { type: "string", minLength: 1, maxLength: 100 },
    priority: text, start_time: text, duration_min: number, objective: text, intensity: text, rationale: text,
    constraints: { type: "array", maxItems: 100, items: text },
    exercises: { type: "array", maxItems: 200, items: plannedExercise },
    workout_link: { anyOf: [{ type: "null" }, {
      type: "object", additionalProperties: false, required: ["workout_id"],
      properties: { workout_id: id, uid: id, provider: { const: "intervals" },
        event_id: { type: "integer", minimum: 1 } },
      anyOf: [
        { not: { anyOf: [{ required: ["uid"] }, { required: ["provider"] }, { required: ["event_id"] }] } },
        { required: ["uid", "provider", "event_id"] },
      ],
    }] },
  },
};
const actualSet = {
  type: "object", additionalProperties: false, required: ["set_id", "recorded_name"],
  properties: {
    set_id: id, ...refs, recorded_name: { type: ["string", "null"], minLength: 1, maxLength: 500 },
    type: setType, reps: number, load, rir: number, tempo: text, notes: text,
  },
};
const actualSession = {
  type: "object", additionalProperties: false, required: ["session_id", "sport", "sets"],
  properties: {
    session_id: id, sport: { type: "string", minLength: 1, maxLength: 100 },
    planned_session_id: { anyOf: [id, { type: "null" }] },
    provider_activity: { type: ["object", "null"], additionalProperties: false,
      required: ["provider", "account_id", "external_id"],
      properties: { provider: id, account_id: id, external_id: id } },
    provenance: text, started_at: text, duration_min: number, notes: text,
    measured: { type: ["object", "null"] },
    sets: { type: "array", maxItems: 2000, items: actualSet },
  },
};
const schemas = {
  plan: {
    type: "object", additionalProperties: false, required: ["version", "date", "status", "sessions"],
    properties: {
      version: { const: "DAY_PLAN v2" }, date: { type: "string" },
      status: { enum: ["planned", "updated"] },
      strategy_ref: { type: ["object", "null"], additionalProperties: false,
        required: ["plan_id", "revision"], properties: { plan_id: id,
          revision: { type: "integer", minimum: 1 }, phase_id: { anyOf: [id, { type: "null" }] } } },
      sessions: { type: "array", maxItems: 50, items: plannedSession },
      nutrition: { type: ["object", "null"] }, supplements: { type: ["object", "null"] }, notes: text,
    },
  },
  actual: {
    type: "object", additionalProperties: false, required: ["version", "date", "sessions"],
    properties: {
      version: { const: "DAILY_ACTUALS v2" }, date: { type: "string" },
      sessions: { type: "array", maxItems: 50, items: actualSession },
      observations: { type: ["object", "null"] }, nutrition: { type: ["object", "null"] },
      supplements: { type: ["object", "null"] }, notes: text,
    },
  },
};

const ajv = new Ajv({ allErrors: true, ownProperties: true });
const validators = Object.fromEntries(Object.entries(schemas).map(([key, schema]) => [key, ajv.compile(schema)]));

function validateSessionDay(kind, value) {
  const validate = validators[kind];
  if (!validate) throw new TypeError("Unknown session day kind.");
  if (!validate(value) || !validDate(value.date)) return false;
  const sessionIds = value.sessions.map((session) => session.session_id);
  if (new Set(sessionIds).size !== sessionIds.length) return false;
  if (kind === "actual") {
    const setIds = value.sessions.flatMap((session) => session.sets.map((set) => set.set_id));
    if (new Set(setIds).size !== setIds.length) return false;
    const providers = value.sessions.filter((session) => session.provider_activity)
      .map(({ provider_activity: item }) => JSON.stringify([item.provider, item.account_id, item.external_id]));
    if (new Set(providers).size !== providers.length) return false;
  } else {
    for (const session of value.sessions) {
      for (const exercise of session.exercises) {
        for (const set of exercise.sets) {
          if (set.reps?.min != null && set.reps?.max != null && set.reps.min > set.reps.max) return false;
        }
      }
    }
  }
  return true;
}

module.exports = { schemas, validateSessionDay };

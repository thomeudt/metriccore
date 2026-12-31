const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const yaml = require("js-yaml");
const Ajv = require("ajv");
const Ajv2020 = require("ajv/dist/2020");
const express = require("express");
const request = require("supertest");
const sqlite3 = require("sqlite3");
const { validDate } = require("../services/isoDate");
const { validateSessionDay } = require("../schemas/sessionV2");

const root = path.join(__dirname, "..");
const spec = yaml.safeLoad(fs.readFileSync(path.join(root, "openapi.yaml"), "utf8"));
const methods = ["get", "put", "post", "patch", "delete", "options", "head", "trace"];
const tags = [
  "Health", "Session days", "Planned workouts", "Exercises", "Masterplan",
  "Dashboard and statistics", "Nutrition", "Body and photos",
  "Intervals.icu", "Planner", "Sign-in and account", "Legacy v1 days", "Deprecated",
];
const clone = (value) => JSON.parse(JSON.stringify(value));

function visit(value, fn) {
  if (!value || typeof value !== "object") return;
  fn(value);
  Object.values(value).forEach((child) => visit(child, fn));
}

function resolveReference(file, pointer) {
  const [filename, fragment = ""] = pointer.split("#");
  const targetFile = filename ? path.resolve(path.dirname(file), filename) : file;
  const document = targetFile === path.join(root, "openapi.yaml")
    ? spec : JSON.parse(fs.readFileSync(targetFile, "utf8"));
  return fragment.split("/").slice(1).reduce((value, part) => {
    const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!value || !Object.hasOwn(value, key)) throw new Error(`Unresolved reference: ${pointer}`);
    return value[key];
  }, document);
}

test("the YAML satisfies the OpenAPI 3.1 document schema", () => {
  // https://spec.openapis.org/oas/3.1/schema/2022-10-07
  // The standalone fallback dynamic anchor is equivalent to this static
  // reference and avoids Ajv's dynamic-anchor scope.
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/openapi-3.1-schema.json"), "utf8"));
  visit(schema, (node) => {
    if (node.$dynamicRef === "#meta") {
      delete node.$dynamicRef;
      node.$ref = "#/$defs/schema";
    }
  });
  const validate = new Ajv2020({ allErrors: true, strict: false, validateFormats: false }).compile(schema);
  expect(validate(spec) ? [] : validate.errors).toEqual([]);
});

test("all local and external references resolve", () => {
  expect(spec.openapi).toBe("3.1.0");
  expect(spec.info.title).toBeTruthy();
  expect(spec.info.version).toBeTruthy();
  expect(spec.paths).toBeDefined();
  const pending = [path.join(root, "openapi.yaml")];
  const checked = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (checked.has(file)) continue;
    checked.add(file);
    const document = file.endsWith(".yaml") ? spec : JSON.parse(fs.readFileSync(file, "utf8"));
    visit(document, (node) => {
      if (!node.$ref) return;
      expect(typeof node.$ref).toBe("string");
      expect(resolveReference(file, node.$ref)).toBeDefined();
      const filename = node.$ref.split("#")[0];
      if (filename) pending.push(path.resolve(path.dirname(file), filename));
    });
  }
});

test("reviewed descriptions retain their complete text without stray schema keys", () => {
  const context = spec.paths["/api/training/coaching-context"].get.responses["200"]
    .content["application/json"].schema.properties;
  const schemas = spec.components.schemas;
  const descriptions = [
    [context.strategy, "Current plan text (up to 500 characters), phase, targets, overrides, and weekly-template expectations."],
    [context.planning, "Saved plans, comparisons, and dates without saved plans."],
    [context.data_quality, "Coverage, historical exclusions, duplicates, invalid records, and calculation limitations."],
    [schemas.ExerciseOccurrenceReference.properties.source_version, "SHA-256 fingerprint of the source ID, date and content."],
    [schemas.ExerciseCoverage.properties.occurrences.items.properties.recorded_personal_id,
      "Personal identity already present in the source, if any."],
    [schemas.ExerciseCoverage.properties.blockers.items.properties.raw_value,
      "Original text or invalid source value, when available."],
  ];
  for (const [schema, description] of descriptions) {
    expect(schema.description).toBe(description);
    expect(Object.values(schema)).not.toContain(null);
  }
});

test("every operation has an ID, summary, one known tag, and a response; paths follow tag order", () => {
  expect(spec.tags.map((tag) => tag.name)).toEqual(tags);
  spec.tags.forEach((tag) => expect(tag.description).toEqual(expect.any(String)));
  const ids = new Set();
  let previous = -1;
  for (const [url, item] of Object.entries(spec.paths)) {
    expect(url.startsWith("/")).toBe(true);
    const operations = methods.filter((method) => item[method]);
    expect(operations.length).toBeGreaterThan(0);
    for (const method of operations) {
      const operation = item[method];
      expect(operation.operationId).toEqual(expect.any(String));
      expect(operation.operationId.length).toBeGreaterThan(0);
      expect(ids.has(operation.operationId)).toBe(false);
      ids.add(operation.operationId);
      expect(operation.summary).toEqual(expect.any(String));
      expect(operation.summary.length).toBeGreaterThan(0);
      expect(operation.tags).toHaveLength(1);
      const index = tags.indexOf(operation.tags[0]);
      expect(index).toBeGreaterThanOrEqual(previous);
      previous = index;
      expect(Object.keys(operation.responses).length).toBeGreaterThan(0);
      if (url.startsWith("/api/coach/")) {
        expect(operation.deprecated).toBe(true);
        expect(operation.description).toContain(url.replace("/api/coach/", "/api/training/"));
      }
    }
  }
});

describe("v2 day schemas", () => {
  const ajv = new Ajv({ allErrors: true, strict: false });
  ajv.addFormat("date", validDate);
  const objects = (value) => Array.isArray(value)
    ? value.filter((item) => item && typeof item === "object" && !Array.isArray(item)) : [];
  const sessions = (day) => objects(day.sessions);
  const unique = (values) => new Set(values).size === values.length;
  const invariants = {
    "x-metriccore-unique-session-ids": (day) =>
      unique(sessions(day).map((session) => session.session_id).filter((id) => typeof id === "string")),
    "x-metriccore-unique-set-ids": (day) =>
      unique(sessions(day).flatMap((session) => objects(session.sets))
        .map((set) => set.set_id).filter((id) => typeof id === "string")),
    "x-metriccore-unique-provider-identities": (day) =>
      unique(sessions(day).map((session) => session.provider_activity)
        .filter((provider) => provider && typeof provider === "object" &&
          [provider.provider, provider.account_id, provider.external_id].every((id) => typeof id === "string"))
        .map((provider) => JSON.stringify([provider.provider, provider.account_id, provider.external_id]))),
    "x-metriccore-ordered-repetition-range": (day) =>
      sessions(day).flatMap((session) => objects(session.exercises))
        .flatMap((exercise) => objects(exercise.sets)).every((set) => {
          const reps = set.reps;
          return !reps || typeof reps.min !== "number" || typeof reps.max !== "number" || reps.min <= reps.max;
        }),
  };
  for (const [keyword, validate] of Object.entries(invariants)) {
    ajv.addKeyword({ keyword, type: "object", schemaType: "boolean", errors: false,
      validate: (enabled, day) => !enabled || validate(day) });
  }
  ajv.addSchema({ $id: "urn:metriccore:openapi", components: spec.components });
  const validators = {
    plan: ajv.compile({ $ref: "urn:metriccore:openapi#/components/schemas/DayPlanV2" }),
    actual: ajv.compile({ $ref: "urn:metriccore:openapi#/components/schemas/DailyActualsV2" }),
  };
  const plan = spec.components.examples.DayPlanV2.value;
  const actual = spec.components.examples.DailyActualsV2.value;
  const mutations = [
    ["plan example", "plan", plan, true],
    ["actual example", "actual", actual, true],
    ["unknown plan field", "plan", { ...plan, unexpected: true }, false],
    ["unknown planned session field", "plan", { ...plan, sessions: [{ ...plan.sessions[0], unexpected: true }] }, false],
    ["unknown actual set field", "actual", {
      ...actual, sessions: [{ ...actual.sessions[0], sets: [{ ...actual.sessions[0].sets[0], unexpected: true }] }],
    }, false],
    ["invalid calendar date", "plan", { ...plan, date: "2030-02-30" }, false],
    ["wrong version", "plan", { ...plan, version: actual.version }, false],
    ["missing required status", "plan", (({ status, ...rest }) => rest)(plan), false],
    ["negative load", "plan", {
      ...plan, sessions: [{ ...plan.sessions[0], exercises: [{
        ...plan.sessions[0].exercises[0],
        sets: [{ ...plan.sessions[0].exercises[0].sets[0], load: { value: -1 } }],
      }] }],
    }, false],
    ["incomplete workout identity", "plan", {
      ...plan, sessions: [{ ...plan.sessions[0], workout_link: { workout_id: "workout-1", uid: "u" } }],
    }, false],
    ["complete workout identity", "plan", {
      ...plan, sessions: [{ ...plan.sessions[0], workout_link: {
        workout_id: "workout-1", uid: "u", provider: "intervals", event_id: 123,
      } }],
    }, true],
    ["nullable and open fields", "actual", {
      ...actual, observations: { arbitrary: 1 }, sessions: [{ ...actual.sessions[0], measured: { custom: 2 },
        provider_activity: null }],
    }, true],
    ["provider IDs can be reused across accounts", "actual", {
      ...actual, sessions: [
        { ...actual.sessions[0], provider_activity: { provider: "intervals", account_id: "a", external_id: "1" } },
        { ...actual.sessions[0], session_id: "another", sets: [],
          provider_activity: { provider: "intervals", account_id: "b", external_id: "1" } },
      ],
    }, true],
    ["nullable repetition bound", "plan", {
      ...plan, sessions: [{ ...plan.sessions[0], exercises: [{
        ...plan.sessions[0].exercises[0],
        sets: [{ ...plan.sessions[0].exercises[0].sets[0], reps: { min: null, max: 6 } }],
      }] }],
    }, true],
    ["unknown provider field", "actual", {
      ...actual, sessions: [{ ...actual.sessions[0], provider_activity: {
        provider: "intervals", account_id: "account", external_id: "123", extra: true,
      } }],
    }, false],
  ];

  test.each(mutations)("%s is accepted or rejected consistently", (_name, kind, value, expected) => {
    expect(validators[kind](value)).toBe(expected);
    expect(validateSessionDay(kind, value)).toBe(expected);
  });

  test("day response, conflict and reconciliation examples match their contracts", () => {
    const operation = spec.paths["/api/v2/sessions/{kind}/{date}"];
    const compile = (schema) => {
      const standalone = clone(schema);
      visit(standalone, (node) => {
        if (node.$ref?.startsWith("#/")) node.$ref = `urn:metriccore:openapi${node.$ref}`;
      });
      return ajv.compile(standalone);
    };
    const getResponse = compile(operation.get.responses["200"].content["application/json"].schema);
    const putResponse = compile(operation.put.responses["200"].content["application/json"].schema);
    const conflict = compile(operation.put.responses["409"].content["application/json"].schema);
    const reconcile = compile(spec.paths["/api/v2/sessions/plans/{date}/sessions/{sessionId}/workout-sync/reconcile"]
      .post.requestBody.content["application/json"].schema);
    expect(getResponse({ day: null, revision: 0 })).toBe(true);
    for (const day of [plan, actual]) {
      expect(getResponse({ day, revision: 1 })).toBe(true);
      expect(putResponse({ day, revision: 1 })).toBe(true);
    }
    expect(putResponse({ day: null, revision: 0 })).toBe(false);
    expect(conflict(spec.components.examples.RevisionConflict.value)).toBe(true);
    expect(reconcile(spec.components.examples.WorkoutReconciliation.value)).toBe(true);
  });

  test("import, workout link and move request schemas enforce their reviewed shapes", () => {
    const compileRequest = (url, method) => {
      const schema = clone(spec.paths[url][method].requestBody.content["application/json"].schema);
      visit(schema, (node) => {
        if (node.$ref?.startsWith("#/")) node.$ref = `urn:metriccore:openapi${node.$ref}`;
      });
      return ajv.compile(schema);
    };
    const importActivity = compileRequest("/api/v2/sessions/actuals/import", "post");
    const link = compileRequest("/api/v2/sessions/plans/{date}/sessions/{sessionId}/workout-link", "put");
    const preview = compileRequest("/api/v2/sessions/plans/{date}/move-preview", "post");
    const move = compileRequest("/api/v2/sessions/plans/{date}/move", "post");
    const session = { session_id: "ride", sport: "cycling", sets: [],
      provider_activity: { provider: "intervals", account_id: "account", external_id: "123" } };
    const imported = { date: "2026-12-26", session };
    expect(importActivity(imported)).toBe(true);
    expect(importActivity({ ...imported, extra: true })).toBe(false);
    expect(importActivity({ ...imported, session: { ...session, provider_activity: null } })).toBe(false);
    expect(importActivity({ ...imported, session: { ...session, provider_activity: { provider: "intervals" } } })).toBe(false);
    expect(importActivity({ ...imported, session: { sport: "cycling", sets: [], provider_activity: session.provider_activity } }))
      .toBe(false);
    expect(link({ link: null })).toBe(true);
    expect(link({ link: { workout_id: "workout" } })).toBe(true);
    expect(link({ link: { workout_id: "workout", uid: "u", provider: "intervals", event_id: 1 } })).toBe(true);
    expect(link({ link: { workout_id: "workout", uid: "u" } })).toBe(false);
    expect(link({ link: {} })).toBe(false);
    expect(link({ link: null, extra: true })).toBe(false);
    const details = { destination: "2026-12-27", targetRevision: 0, swap: false };
    expect(preview(details)).toBe(true);
    expect(preview({ ...details, affectedLinks: [] })).toBe(false);
    expect(preview({ ...details, extra: true })).toBe(false);
    expect(move(details)).toBe(false);
    expect(move({ ...details, affectedLinks: [] })).toBe(true);
    expect(move({ ...details, affectedLinks: [], extra: true })).toBe(false);
  });

  test.each([
    ["duplicate session IDs", "plan", () => ({ ...plan, sessions: [plan.sessions[0], clone(plan.sessions[0])] })],
    ["duplicate actual session IDs", "actual", () => ({
      ...actual, sessions: [actual.sessions[0], { ...clone(actual.sessions[0]), sets: [] }],
    })],
    ["inverted repetition range", "plan", () => {
      const value = clone(plan);
      value.sessions[0].exercises[0].sets[0].reps = { min: 8, max: 6 };
      return value;
    }],
    ["duplicate set IDs", "actual", () => {
      const value = clone(actual);
      value.sessions.push({ ...clone(value.sessions[0]), session_id: "another" });
      return value;
    }],
    ["duplicate provider identities", "actual", () => {
      const value = clone(actual);
      value.sessions[0].provider_activity = { provider: "intervals", account_id: "a", external_id: "1" };
      value.sessions.push({ ...clone(value.sessions[0]), session_id: "another", sets: [] });
      return value;
    }],
  ])("%s is rejected by the extended schema and runtime", (_name, kind, makeValue) => {
    const value = makeValue();
    expect(validators[kind](value)).toBe(false);
    expect(validateSessionDay(kind, value)).toBe(false);
  });
});

describe("registered Express routes", () => {
  let app;
  let db;
  const mounts = [];

  beforeAll(async () => {
    db = new sqlite3.Database(":memory:");
    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async () => ({ userId: "test-user" }),
      requireCsrf: async () => true,
    }));
    jest.doMock("../services/openaiClient", () => ({}));
    const use = express.application.use;
    const useSpy = jest.spyOn(express.application, "use").mockImplementation(function (...args) {
      const prefix = typeof args[0] === "string" ? args[0] : "";
      for (const value of args) {
        if (typeof value === "function" && Array.isArray(value.stack)) mounts.push({ prefix, router: value });
      }
      return use.apply(this, args);
    });
    const listen = jest.spyOn(express.application, "listen").mockImplementation(function () { app = this; });
    try {
      require("../server");
    } finally {
      useSpy.mockRestore();
      listen.mockRestore();
    }
    await request(app).get("/api/exercises").expect(200);
  });

  afterAll(async () => {
    await promisify(db.close.bind(db))();
  });

  test("serves Connect JSON before static and SPA handling using an isolated database", async () => {
    const keys = ["METRICCORE_OIDC_ISSUER", "METRICCORE_OIDC_AUDIENCE", "METRICCORE_OIDC_JWKS_URI",
      "OIDC_ALLOWED_GROUPS", "METRICCORE_CONNECT_CLIENT_ID", "METRICCORE_OIDC_CLIENT_ID"];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      Object.assign(process.env, {
        METRICCORE_OIDC_ISSUER: "https://id.example",
        METRICCORE_OIDC_AUDIENCE: "https://metriccore.example/api",
        METRICCORE_OIDC_JWKS_URI: "https://id.example/jwks",
        OIDC_ALLOWED_GROUPS: "synthetic",
        METRICCORE_CONNECT_CLIENT_ID: "native-client",
        METRICCORE_OIDC_CLIENT_ID: "browser-client",
      });
      const metadata = await request(app).get("/.well-known/metriccore-connect")
        .set("Host", "other.example").expect(200).expect("Content-Type", /json/);
      expect(metadata.body.server_url).toBe("https://metriccore.example");
      const status = await request(app).get("/api/v1/connect/status").expect(401);
      expect(status.body.code).toBe("invalid_token");
      delete process.env.METRICCORE_CONNECT_CLIENT_ID;
      const unavailable = await request(app).get("/.well-known/metriccore-connect").expect(503);
      expect(unavailable.body.code).toBe("connect_not_configured");
    } finally {
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });

  test("documented and registered methods and paths agree, with explicit routing exceptions", () => {
    const normalize = (url) => url.replace(/:[A-Za-z0-9_]+|\{[^}]+\}/g, "{}").replace(/\/$/, "") || "/";
    const actual = new Set();
    function collect(stack, prefix = "") {
      for (const layer of stack) {
        if (!layer.route) continue;
        const routePaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const routePath of routePaths) {
          if (routePath instanceof RegExp) {
            expect(prefix).toBe("");
            expect(routePath.source).toBe("^(?!\\/api).*");
            continue;
          }
          expect(typeof routePath).toBe("string");
          for (const method of Object.keys(layer.route.methods)) {
            actual.add(`${method.toUpperCase()} ${normalize(prefix + routePath)}`);
          }
        }
      }
    }
    collect(app.router.stack);
    for (const { prefix, router } of mounts) collect(router.stack, prefix);

    const documented = new Set();
    for (const [url, item] of Object.entries(spec.paths)) {
      const paths = url.includes("{kind}") ? ["plans", "actuals"].map((kind) => url.replace("{kind}", kind)) : [url];
      for (const method of methods.filter((name) => item[name])) {
        for (const expanded of paths) documented.add(`${method.toUpperCase()} ${normalize(expanded)}`);
      }
    }

    // Express supplies HEAD and OPTIONS automatically. The SPA fallback is a
    // regular expression; OAuth protected-resource subpaths are middleware.
    // The documented {kind} path represents two concrete router paths.
    const onlyCode = [...actual].filter((route) => !documented.has(route)).sort();
    const onlySpec = [...documented].filter((route) => !actual.has(route)).sort();
    expect({ onlyCode, onlySpec }).toEqual({ onlyCode: [], onlySpec: [] });
  });
});

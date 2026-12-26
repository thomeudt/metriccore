import { expect, it } from "vitest";
import { sessionPlanSuggestions } from "./sessionPlanSuggestions.js";

it("matches counted prescriptions by identity and occurrence without merging variants", () => {
  const first = { type: "working", count: 2, tempo: "3110" };
  const second = { type: "backoff", count: 1, tempo: "2010" };
  const plan = { exercises: [{ exercise_id: "squat", variant_id: "barbell", sets: [first, second] }] };
  const identity = { exercise_id: "squat", variant_id: "barbell" };
  expect(sessionPlanSuggestions([
    { ...identity, type: "working" }, { ...identity, type: "working" }, { ...identity, type: "backoff" },
    { ...identity }, { exercise_id: "squat", variant_id: "other" },
  ], plan)).toEqual([first, first, second, null, null]);
});

it("does not guess from names, duplicate plan identities, or inconsistent set types", () => {
  const prescription = { type: "working", count: 2 };
  const exercise = { exercise_id: "squat", recorded_name: "Squat", sets: [prescription] };
  expect(sessionPlanSuggestions([{ recorded_name: "Squat" }], { exercises: [exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ exercise_id: "squat" }], { exercises: [exercise, exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ exercise_id: "squat", type: "warm-up" }], { exercises: [exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ personal_exercise_id: "personal", exercise_id: "squat" }], { exercises: [exercise] })).toEqual([null]);
});

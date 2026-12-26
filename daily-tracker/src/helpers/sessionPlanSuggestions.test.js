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

it("does not guess from one-sided IDs, duplicate plan identities, or inconsistent set types", () => {
  const prescription = { type: "working", count: 2 };
  const exercise = { exercise_id: "squat", recorded_name: "Squat", sets: [prescription] };
  expect(sessionPlanSuggestions([{ recorded_name: "Squat" }], { exercises: [exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ exercise_id: "squat" }], { exercises: [exercise, exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ exercise_id: "squat", type: "warm-up" }], { exercises: [exercise] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ personal_exercise_id: "personal", exercise_id: "squat" }], { exercises: [exercise] })).toEqual([null]);
});

it("matches an exact unique name only when both sides have no IDs", () => {
  const first = { count: 1, tempo: "3010" };
  const second = { count: 1, tempo: "4010" };
  const exercise = { recorded_name: "Squat", sets: [first, second] };
  const plan = { exercises: [exercise] };
  expect(sessionPlanSuggestions([{ recorded_name: "Squat" }, { recorded_name: "Squat" }], plan)).toEqual([first, second]);
  expect(sessionPlanSuggestions([{ recorded_name: "squat" }], plan)).toEqual([null]);
  expect(sessionPlanSuggestions([{ recorded_name: "Squat", exercise_id: "one" }], plan)).toEqual([null]);
  expect(sessionPlanSuggestions([{ recorded_name: "Squat", variant_id: "one" }], plan)).toEqual([null]);
  expect(sessionPlanSuggestions([{ recorded_name: "Squat", variant_id: "one" }], {
    exercises: [{ ...exercise, variant_id: "other" }],
  })).toEqual([null]);
  expect(sessionPlanSuggestions([{ recorded_name: "Squat" }], { exercises: [exercise, { ...exercise, exercise_id: "one" }] })).toEqual([null]);
  expect(sessionPlanSuggestions([{ recorded_name: "Squat", exercise_id: "one" }], {
    exercises: [{ ...exercise, exercise_id: "other" }],
  })).toEqual([null]);
});

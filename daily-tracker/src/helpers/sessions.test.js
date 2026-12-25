import { expect, it } from "vitest";
import { classifySession, describeSets, lastSetsFor, sessionTitle } from "./sessions.js";
import { loggerHistory } from "./sessionLoggerHistory.js";
import { blankActuals, initializeActualsFromPlan, withDraftSections } from "../utils.js";

it("projects mixed history only with explicit identities and kg loads", () => {
  const identity = { personal_exercise_id: "personal", exercise_id: "press", variant_id: "v" };
  const items = [
    { source: "legacy", date: "2026-03-01", data: { gym: { sets: [
      { exercise: "Presse", ...identity, reps: 6, load: 35 },
      { exercise: "Presse", reps: 9, load: 80 },
    ] } } },
    { source: "v2", date: "2026-03-02", data: { sessions: [{ sets: [
      { recorded_name: "Presse alt", ...identity, reps: 8, load: { value: 40, unit: "kg" } },
      { recorded_name: "Andere", personal_exercise_id: "other", reps: 9, load: { value: 70, unit: "lb" } },
    ] }] } },
  ];
  const result = loggerHistory(items, "2026-03-03");
  expect(lastSetsFor(result.entries, "Presse", "2026-03-03", identity)).toMatchObject({
    date: "2026-03-02", sets: [{ reps: 8, load: 40 }],
  });
  expect(lastSetsFor(result.entries, "Presse", "2026-03-03", { exercise: "Presse" })).toBeNull();
  expect(lastSetsFor(result.entries, "Andere", "2026-03-03", { personal_exercise_id: "other" })).toBeNull();
});

it("does not choose a historical session when the same exercise occurs twice that day", () => {
  const set = { recorded_name: "Presse", personal_exercise_id: "p", reps: 8, load: { value: 40, unit: "kg" } };
  const result = loggerHistory([
    { source: "v2", date: "2026-03-01", data: { sessions: [{ sets: [set] }, { sets: [set] }] } },
  ], "2026-03-02");
  expect(result.ambiguous).toBe(true);
  expect(lastSetsFor(result.entries, "Presse", "2026-03-02", { personal_exercise_id: "p" })).toBeNull();
});

it("does not fall back to older kg values after an incompatible load", () => {
  const identity = { personal_exercise_id: "p" };
  const result = loggerHistory([
    { source: "legacy", date: "2026-02-28", data: { gym: { sets: [
      { exercise: "Presse", ...identity, reps: 8, load: 40 },
    ] } } },
    { source: "v2", date: "2026-03-01", data: { sessions: [{ sets: [
      { recorded_name: "Presse", ...identity, reps: 8, load: { value: 100, unit: "lb" } },
    ] }] } },
  ], "2026-03-02");
  expect(result.incompatible).toBe(true);
  expect(lastSetsFor(result.entries, "Presse", "2026-03-02", identity)).toBeNull();
});

it("ordnet Einheiten aus dem Plan zu", () => {
  const kinds = (session, type) => classifySession({ session, type });
  expect(kinds("Z2 Easy (Short) OR Upper B")).toEqual({ gym: true, ride: true, rest: false });
  expect(kinds("Sweet Spot / TTE OR Z2 Base OR Ruhe")).toEqual({ gym: false, ride: true, rest: true });
  expect(kinds("Lower A")).toEqual({ gym: true, ride: false, rest: false });
  expect(kinds("", "Ride_or_rest").ride).toBe(true);
  expect(sessionTitle({ session: "A OR B" })).toBe("A oder B");
});

it("fasst gleiche Saetze zusammen", () => {
  expect(describeSets([{ reps: 10, load: 166.5 }, { reps: 10, load: 166.5 }])).toBe("2 × 10 × 166,5 kg");
  expect(describeSets([{ reps: 13, load: 39 }, { reps: 12, load: 39 }])).toBe("13 / 12 × 39 kg");
});

it("compares personal identities without guessing a shared machine", () => {
  const history = [{ date: "2026-12-20", data: { date: "2026-12-20", gym: { sets: [
    { exercise: "Presse", personal_exercise_id: "a", exercise_id: "leg-press", reps: 8, load: 100 },
    { exercise: "Presse", personal_exercise_id: "b", exercise_id: "leg-press", reps: 8, load: 150 },
    { exercise: "Presse", exercise_id: "leg-press", reps: 8, load: 200 },
  ] } } }];
  const selected = { exercise: "Presse", personal_exercise_id: "a", exercise_id: "leg-press" };
  expect(lastSetsFor(history, "Presse", "2026-12-24", selected).sets).toHaveLength(1);
  expect(lastSetsFor(history, "Presse", "2026-12-24", { exercise: "Presse", exercise_id: "leg-press" })).toBeNull();
  expect(lastSetsFor(history, "Presse", "2026-12-24", { ...selected, variant_id: "new-variant" })).toBeNull();
});

it("preserves prescribed exercise identities when creating actual sets", () => {
  const actuals = initializeActualsFromPlan({ gym: { targets: [{
    exercise: "Meine Presse", sets: "2x8-10", exercise_id: "leg-press",
    variant_id: "variant", personal_exercise_id: "personal",
  }] } });
  expect(actuals.gym.sets).toHaveLength(2);
  expect(actuals.gym.sets[0]).toMatchObject({
    exercise: "Meine Presse", exercise_id: "leg-press", variant_id: "variant",
    personal_exercise_id: "personal",
  });
});

it("beginnt ohne Plan leer und veraendert gespeicherte Tage nicht", () => {
  const blank = blankActuals("2026-12-24");
  expect(blank.gym.done || blank.ride.done).toBe(false);
  expect(blank).not.toHaveProperty("sleep_h");
  expect(blank).not.toHaveProperty("stress");

  const saved = { date: "2026-12-24", sleep_h: 8, gym: { done: true, sets: [{ reps: 8 }] } };
  const draft = withDraftSections(saved);
  draft.gym.sets[0].reps = 9;
  expect(saved.gym.sets[0].reps).toBe(8);
  expect(draft.gym.feels).toBeDefined();
  expect(draft).not.toHaveProperty("stress");
});

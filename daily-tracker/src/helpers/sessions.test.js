import { expect, it } from "vitest";
import { classifySession, describeSets, lastSetsFor, sessionTitle } from "./sessions.js";
import { blankActuals, initializeActualsFromPlan, withDraftSections } from "../utils.js";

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

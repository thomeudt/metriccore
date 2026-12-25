import { expect, it } from "vitest";
import { classifySession, describeSets, sessionTitle } from "./sessions.js";
import { blankActuals, withDraftSections } from "../utils.js";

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

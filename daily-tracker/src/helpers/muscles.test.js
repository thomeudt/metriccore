import { expect, it } from "vitest";
import { matchesGroup, muscleGroup } from "./muscles.js";

const groupsOf = (exercise) => ["quads", "gastrocnemius", "delts_side_rear", "lat", "arms_triceps_bias"]
  .filter((key) => matchesGroup(exercise, muscleGroup(key)));

// Namen aus echten Trainingstagen
it.each([
  ["Beinpresse", ["quads"]],
  ["Leg Extension CT VMO Feeder (constant tension)", ["quads"]],
  ["V-Squat oder Leg Press", ["quads"]],
  ["Leg Press Calf Raise (Knie nahezu gestreckt)", ["gastrocnemius"]],
  ["Wadenpresse", ["gastrocnemius"]],
  ["Seated Calf Raise", []],
  ["Seitheben Kurzhanteln", ["delts_side_rear"]],
  ["Cable or DB Lateral Raise", ["delts_side_rear"]],
  ["Reverse Pec Deck", ["delts_side_rear"]],
  ["Latzug neutral", ["lat"]],
  ["Straight-Arm Cable Pulldown (lat activation; no biceps)", ["lat"]],
  ["Brustgestütztes Rudern", []],
  ["Lying Leg Curl", []],
  ["Incline DB Curl", ["arms_triceps_bias"]],
  ["Rope Pushdown", ["arms_triceps_bias"]],
])("%s", (exercise, expected) => {
  expect(groupsOf(exercise)).toEqual(expected);
});

it("erkennt alte und neue Schluessel, aber keine fremden", () => {
  expect(muscleGroup("quads_vmo").label).toBe("Quads");
  expect(muscleGroup("calves_left_bias").label).toBe("Waden");
  expect(muscleGroup("delts_rear_side").label).toBe("Seitl./hint. Delts");
  expect(muscleGroup("neck")).toBeNull();
});

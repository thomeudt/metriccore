import { describe, expect, it } from "vitest";
import { strengthProgression } from "./strengthProgression.js";

describe("strengthProgression", () => {
  it("shows exact names across versions without merging aliases or conflicting identities", () => {
    const result = strengthProgression([
      { source: "legacy", date: "2025-01-01", data: { gym: { done: true, sets: [
        { exercise: "Row", reps: 8, load: 40 }, { exercise: "Conflict", reps: 8, load: 20, personal_exercise_id: "a" },
      ] } } },
      { source: "v2", date: "2025-01-02", data: { sessions: [{ session_id: "gym", sport: "strength", sets: [
        { recorded_name: "Row", reps: 9, load: { value: 42, unit: "kg", convention: "total" } },
        { recorded_name: "row", reps: 10, load: { value: 20, unit: "lb" } },
        { recorded_name: "Conflict", personal_exercise_id: "b", reps: 9, load: { value: 20, unit: "kg" } },
      ] }] } },
    ]);
    expect(result.exercises.map((group) => group.name).sort()).toEqual(["Conflict", "Conflict", "Row", "row"].sort());
    expect(result.exercises.find((group) => group.name === "Row").points).toMatchObject([
      { date: "2025-01-01", source: "legacy", reps: 8, load: 40, unit: "kg" },
      { date: "2025-01-02", source: "v2", sessionId: "gym", reps: 9, load: 42, unit: "kg", convention: "total" },
    ]);
    expect(result.incomplete.conflictingNames).toBe(1);
    expect(result.exercises.filter((group) => group.name === "Conflict").map((group) =>
      [group.identity[0], group.points[0].source])).toEqual([["a", "legacy"], ["b", "v2"]]);
  });

  it("reports unknown classification, identity and measurements without inventing values", () => {
    const result = strengthProgression([
      { source: "legacy", date: "2025-01-01", data: { gym: {} } },
      { source: "legacy", date: "2025-01-02", data: { gym: { done: true } } },
      { source: "v2", date: "2025-01-03", data: { sessions: [
        { sport: "other", sets: [] }, { sport: "cycling", sets: [] },
        { sport: "gym", sets: [
          { recorded_name: null, reps: 8 }, { recorded_name: "Row", reps: null, load: { value: 5, unit: null } },
        ] },
      ] } },
    ]);
    expect(result.incomplete).toEqual({ ambiguousDays: 0, unclassified: 1, uncertainDays: 1, missingSets: 1,
      missingIdentity: 1, missingMeasurements: 1, conflictingNames: 0, unverifiedMappings: 0 });
    expect(result.exercises[0].points[0]).toMatchObject({ reps: null, load: 5, unit: null });
  });

  it("keeps recorded sets visible when the legacy gym status is missing or contradictory", () => {
    const set = { exercise: "Row", reps: 8, load: 40 };
    const result = strengthProgression([
      { source: "legacy", date: "2025-01-01", data: { gym: { sets: [set] } } },
      { source: "legacy", date: "2025-01-02", data: { gym: { done: false, sets: [set] } } },
    ]);
    expect(result.incomplete.uncertainDays).toBe(2);
    expect(result.exercises[0].points).toMatchObject([
      { date: "2025-01-01", uncertainStatus: true },
      { date: "2025-01-02", uncertainStatus: true },
    ]);
  });

  it("omits duplicate dates rather than double-counting ambiguous records", () => {
    const gym = { done: true, sets: [{ exercise: "Row", reps: 8, load: 40 }] };
    const result = strengthProgression([
      { source: "legacy", date: "2025-01-01", data: { gym } },
      { source: "v2", date: "2025-01-01", data: { sessions: [] } },
    ]);
    expect(result.exercises).toEqual([]);
    expect(result.incomplete.ambiguousDays).toBe(1);
  });

  it("merges different names only for a verified matching personal identity and tuple", () => {
    const personal = [{ id: "p1", exercise_id: "row", variant_id: null }];
    const items = [
      { source: "legacy", date: "2025-01-01", data: { gym: { done: true, sets: [
        { exercise: "Old row", personal_exercise_id: "p1", exercise_id: "row", reps: 8, load: 40 },
      ] } } },
      { source: "v2", date: "2025-01-02", data: { sessions: [{ session_id: "s", sport: "strength", sets: [
        { recorded_name: "New row", personal_exercise_id: "p1", exercise_id: "row",
          reps: 9, load: { value: 42, unit: "kg" } },
        { recorded_name: "Different variant", personal_exercise_id: "p1", exercise_id: "row", variant_id: "other",
          reps: 8, load: { value: 20, unit: "kg" } },
        { recorded_name: "No confirmation", exercise_id: "row", reps: 8, load: { value: 20, unit: "kg" } },
      ] }] } },
    ];
    const result = strengthProgression(items, personal);
    const merged = result.exercises.find((entry) => entry.names.includes("Old row"));
    expect(merged.names).toEqual(["New row", "Old row"]);
    expect(merged.points.map((point) => [point.name, point.source])).toEqual([["Old row", "legacy"], ["New row", "v2"]]);
    expect(result.exercises).toHaveLength(3);
    expect(result.incomplete.unverifiedMappings).toBe(1);
    expect(strengthProgression(items).exercises).toHaveLength(4);
  });

  it("uses only version- and location-matched confirmed legacy occurrence mappings", () => {
    const personal = [{ id: "p1", exercise_id: "row", variant_id: null }];
    const mapping = { legacy_id: "7", revision: "r1", location: "/gym/sets/0/exercise",
      personal_exercise_id: "p1", exercise_id: "row", variant_id: null };
    const items = [
      { source: "legacy", legacy_id: 7, revision: "r1", date: "2025-01-01",
        data: { gym: { done: true, sets: [{ exercise: "Old row", reps: 8, load: 40 }] } } },
      { source: "v2", date: "2025-01-02", data: { sessions: [{ sport: "strength", sets: [
        { recorded_name: "New row", personal_exercise_id: "p1", exercise_id: "row", reps: 9, load: { value: 42, unit: "kg" } },
      ] }] } },
    ];
    expect(strengthProgression(items, personal, [mapping]).exercises[0].names).toEqual(["New row", "Old row"]);
    expect(strengthProgression(items, personal, [{ ...mapping, revision: "stale" }]).exercises).toHaveLength(2);
    expect(strengthProgression(items, personal, [{ ...mapping, location: "/gym/sets/1/exercise" }]).exercises).toHaveLength(2);
    items[0].data.gym.sets[0].personal_exercise_id = "different";
    const conflicting = strengthProgression(items, personal, [mapping]);
    expect(conflicting.exercises).toHaveLength(2);
    expect(conflicting.incomplete.unverifiedMappings).toBeGreaterThan(0);
  });

  it("keeps conflicting and unidentified points separate without losing provenance", () => {
    const items = [
      { source: "legacy", date: "2025-01-01", data: { gym: { done: true, sets: [
        { exercise: "Row", exercise_id: "one", reps: 8, load: 40 },
        { exercise: "Row", reps: 7, load: 30 }, { exercise: "Row", reps: 6, load: 25 },
      ] } } },
      { source: "v2", date: "2025-01-02", data: { sessions: [{ session_id: "s", sport: "strength", sets: [
        { recorded_name: "Row", exercise_id: "two", reps: 9, load: { value: 42, unit: "kg" } },
        { recorded_name: "Row", exercise_id: "one", reps: 10, load: { value: 45, unit: "kg" } },
      ] }] } },
    ];
    const result = strengthProgression(items);
    expect(result.incomplete.conflictingNames).toBe(1);
    expect(result.exercises).toHaveLength(4);
    expect(result.exercises.every((exercise) => exercise.conflicting)).toBe(true);
    expect(result.exercises.find((exercise) => exercise.identity[1] === "one").points.map((point) =>
      [point.date, point.source, point.reps])).toEqual([["2025-01-01", "legacy", 8], ["2025-01-02", "v2", 10]]);
    expect(result.exercises.filter((exercise) => exercise.identity.every((id) => id === null)).map((exercise) =>
      exercise.points[0].reps)).toEqual([7, 6]);
    expect(result.exercises.find((exercise) => exercise.identity[1] === "two").points[0].reps).toBe(9);
    expect(new Set(result.exercises.map((exercise) => exercise.key)).size).toBe(4);
  });

  it("does not merge a point with a conflicting confirmed mapping into the recorded identity", () => {
    const personal = [{ id: "p1", exercise_id: null, variant_id: null }, { id: "p2", exercise_id: null, variant_id: null }];
    const items = [{ source: "legacy", legacy_id: 7, revision: "r1", date: "2025-01-01", data: { gym: {
      done: true, sets: [
        { exercise: "Row", personal_exercise_id: "p1", reps: 8, load: 40 },
        { exercise: "Row", personal_exercise_id: "p1", reps: 9, load: 42 },
      ],
    } } }];
    const mappings = [{ legacy_id: "7", revision: "r1", location: "/gym/sets/0/exercise",
      personal_exercise_id: "p2", exercise_id: null, variant_id: null }];
    const result = strengthProgression(items, personal, mappings);
    expect(result.incomplete.conflictingNames).toBe(1);
    expect(result.exercises.map((exercise) => exercise.points.map((point) => point.reps))).toEqual([[8], [9]]);
  });
});

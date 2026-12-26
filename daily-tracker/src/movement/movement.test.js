import { describe, expect, it } from "vitest";
import { exercises } from "./exercises.js";
import { exerciseIndex, findExercise, normalizeExerciseName } from "./exerciseIndex.js";
import { exerciseGeometry } from "./geometry.js";
import { createTempoClock, parseTempo, positionAt, tempoAt, tempoEventsBetween } from "./tempo.js";

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

it.each(["plank", "side-plank", "farmer-carry"])("marks %s as a static voice exercise", (id) => {
  expect(exercises.find((exercise) => exercise.id === id)?.voiceCues).toBe("static");
});

describe("movement geometry", () => {
  for (const exercise of exercises.filter((item) => !item.rig)) {
    it(`preserves limb lengths and finite coordinates for ${exercise.name}`, () => {
      for (let step = 0; step <= 100; step++) {
        const geometry = exerciseGeometry(exercise, step / 100);
        const json = JSON.stringify(geometry);
        expect(json).not.toContain("null");
        if (exercise.motion.joint === "knee") {
          expect(distance(exercise.pose.knee, geometry.movingEnd)).toBeCloseTo(exercise.motion.length, 8);
        } else {
          expect(distance(exercise.pose.shoulder, geometry.joint)).toBeCloseTo(exercise.motion.upperArm, 8);
          expect(distance(geometry.joint, geometry.movingEnd)).toBeCloseTo(exercise.motion.forearm, 8);
        }
      }
      expect(exerciseGeometry(exercise, 0).targetEnd).toEqual(exerciseGeometry(exercise, 1).movingEnd);
    });
  }
  it("uses the prescribed endpoints and pulls the lat bar down", () => {
    const lat = exercises.find((exercise) => exercise.id === "lat-pulldown");
    expect(exerciseGeometry(lat, 0).movingEnd).toEqual(lat.motion.start);
    expect(exerciseGeometry(lat, 1).movingEnd).toEqual(lat.motion.end);
    expect(lat.motion.end[1]).toBeGreaterThan(lat.motion.start[1]);
    const extension = exercises.find((exercise) => exercise.id === "leg-extension");
    expect(exerciseGeometry(extension, 1).movingEnd[0]).toBeGreaterThan(exerciseGeometry(extension, 0).movingEnd[0]);
    expect(() => exerciseGeometry(extension, NaN)).toThrow(TypeError);
  });
});

describe("exercise matching", () => {
  it("normalizes explicit aliases and known suffixes without guessing variants", () => {
    expect(findExercise({ name: "  LYING-leg  curl (Back-off Set) " }, true)?.id).toBe("lying-leg-curl");
    expect(findExercise({ name: "Beinbeuger liegend Top" }, true)?.id).toBe("lying-leg-curl");
    expect(findExercise({ name: "Beinbeuger sitzend" }, true)?.id).toBe("seated-leg-curl");
    expect(findExercise({ name: "Beinbeuger stehend" }, true)).toBeNull();
    expect(findExercise({ name: "Beinbeuger" }, true)).toBeNull();
    expect(findExercise({ id: "unknown", name: "Beinstrecker" }, true)).toBeNull();
    expect(findExercise({ id: "leg-extension", name: "unknown" }, true)?.id).toBe("leg-extension");
    expect(normalizeExerciseName("Übung Ö Ä ß")).toBe(normalizeExerciseName("Uebung Oe Ae ss"));
  });
  it("does not expose draft exercises in production", () => {
    const draft = { id: "test-draft", name: "Testentwurf", aliases: [], review: { status: "draft" } };
    exerciseIndex.push(draft);
    try {
      expect(findExercise({ id: draft.id }, true)).toBe(draft);
      expect(findExercise({ id: draft.id }, false)).toBeNull();
      expect(findExercise({ name: draft.name }, false)).toBeNull();
    } finally {
      exerciseIndex.pop();
    }
  });
});

describe("tempo playback", () => {
  it("plays concentric, target hold, eccentric and starting hold in that order", () => {
    const tempo = parseTempo("3121");
    expect(tempo.phases.map((phase) => phase.key)).toEqual(["concentric", "target", "eccentric", "start"]);
    expect(positionAt(tempo, 0).position).toBe(0);
    expect(positionAt(tempo, 2.5 / 7).position).toBe(1);
    expect(positionAt(tempo, 4.5 / 7).position).toBeCloseTo(0.5);
    expect(positionAt(tempo, 6.5 / 7).position).toBe(0);
  });
  it("interprets X as one second and uses a labelled fallback for invalid movement durations", () => {
    expect(parseTempo("X01X")).toMatchObject({ label: "X01X", fallback: false, total: 3 });
    for (const value of ["", null, "abcd", "0010", "2000", "  "]) {
      expect(parseTempo(value)).toMatchObject({ label: "2010", fallback: true, total: 3 });
    }
    expect(parseTempo("3011").phases.map((phase) => phase.seconds)).toEqual([1, 1, 3]);
  });
  it.each([
    ["3010", "3-0-1-0"], ["Tempo 3010 kontrolliert", "3-0-1-0"],
    ["Tempo: 3-0-1-0", "3-0-1-0"], ["3–0–1–0", "3-0-1-0"],
    ["3/0/1/0", "3-0-1-0"], ["3:0:1:0", "3-0-1-0"],
    ["3.0.1.0", "3-0-1-0"], ["3 0 1 0", "3-0-1-0"],
    ["301", "3-0-1-0"], ["3-0-1", "3-0-1-0"],
    ["10-2-X-12", "10-2-X-12"],
  ])("reads %s as %s", (value, label) => {
    expect(parseTempo(value)).toMatchObject({ fallback: false, displayLabel: label });
  });
  it.each(["kontrolliert", "3010 oder 4010", "3-0-1-0 / 4-0-1-0", "30102", "3-0-1-0-2", "0-0-1-0", "3-0-0-0"])(
    "does not guess from %s", (value) => {
      expect(parseTempo(value)).toMatchObject({ fallback: true, displayLabel: "2-0-1-0" });
    });
  it("uses whole separated seconds in playback", () => {
    expect(parseTempo("10-2-X-12")).toMatchObject({ total: 25 });
  });
  it("reports exact phase and repetition boundaries for future consumers", () => {
    const tempo = parseTempo("3011");
    expect(tempoAt(tempo, 1000, true)).toMatchObject({
      phase: "target", phaseProgress: 0, cycleProgress: 0.2, guidedRepetition: 1,
      holdDurationMs: 1000, elapsedSetMs: 1000, playing: true,
    });
    expect(tempoAt(tempo, 5000)).toMatchObject({ phase: "concentric", guidedRepetition: 2, position: 0 });
    expect(tempoEventsBetween(tempo, -100, 5000)).toEqual([
      { type: "repetition-boundary", repetition: 1, atMs: 0 },
      { type: "phase-transition", phase: "concentric", repetition: 1, atMs: 0 },
      { type: "phase-transition", phase: "target", repetition: 1, atMs: 1000 },
      { type: "phase-transition", phase: "eccentric", repetition: 1, atMs: 2000 },
      { type: "repetition-boundary", repetition: 2, atMs: 5000 },
      { type: "phase-transition", phase: "concentric", repetition: 2, atMs: 5000 },
    ]);
  });
  it("preserves countdown and elapsed time across pause, resume and seeking", () => {
    const clock = createTempoClock(-3000);
    clock.play(100);
    expect(clock.read(2100)).toBe(-1000);
    expect(clock.pause(2100)).toBe(-1000);
    expect(clock.read(50000)).toBe(-1000);
    clock.play(50000);
    expect(clock.read(51000)).toBe(0);
    clock.seek(1500, 51000);
    expect(clock.read(51500)).toBe(2000);
    expect(clock.pause(51500)).toBe(2000);
  });
});

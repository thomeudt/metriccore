import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import catalog from "../../../workout-tracker-backend/catalog/exercises.json";
import { exercises } from "./exercises.js";
import { exerciseIndex, findExercise, normalizeExerciseName } from "./exerciseIndex.js";
import { exerciseGeometry } from "./geometry.js";
import { BODY, rigJoints } from "./rig.js";
import MovementFigure from "./MovementFigure.jsx";

const entries = catalog.exercises.flatMap((exercise) => [
  { key: exercise.id, entry: exercise, muscles: exercise.primary_muscles },
  ...(exercise.variants ?? []).map((variant) => ({ key: `${exercise.id}/${variant.id}`, entry: variant, muscles: exercise.primary_muscles })),
]);
const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]));
const rigs = exercises.filter((exercise) => exercise.rig);
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const steps = Array.from({ length: 101 }, (_, i) => i / 100);

describe("catalog coverage", () => {
  it("covers every catalog exercise and variant with an existing movement", () => {
    expect(entries.filter(({ entry }) => !byId.has(entry.visualization_id)).map(({ key }) => key)).toEqual([]);
    expect(exercises.map((exercise) => exercise.id).filter((id) => !entries.some(({ entry }) => entry.visualization_id === id))).toEqual([]);
  });
  it("keeps index and definitions unique and complete", () => {
    expect(new Set(exerciseIndex.map((item) => item.id)).size).toBe(exerciseIndex.length);
    expect(byId.size).toBe(exercises.length);
    expect([...byId.keys()].sort()).toEqual(exerciseIndex.map((item) => item.id).sort());
    const names = exerciseIndex.flatMap((item) => [...new Set([item.name, ...item.aliases].map(normalizeExerciseName))]);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });
  it("shares a movement only where device and motion are the same", () => {
    const users = new Map();
    for (const { key, entry } of entries) users.set(entry.visualization_id, [...(users.get(entry.visualization_id) ?? []), key]);
    expect([...users.values()].filter((keys) => keys.length > 1)).toEqual([["lateral-raise", "lateral-raise/dumbbell"]]);
  });
  it("resolves catalog names according to each movement's review status", () => {
    for (const { entry } of entries) {
      for (const name of [entry.name.de, entry.name.en, ...entry.aliases]) {
        expect(findExercise({ name }, true)?.id, name).toBe(entry.visualization_id);
        const production = findExercise({ name }, false);
        if (byId.get(entry.visualization_id).review.status === "approved") {
          expect(production?.id, name).toBe(entry.visualization_id);
        } else {
          expect(production, name).toBeNull();
        }
      }
    }
  });
  it("marks the catalog's primary muscles and provides instructions", () => {
    for (const { key, entry, muscles } of entries) {
      const exercise = byId.get(entry.visualization_id);
      if (exercise.muscles) expect([...exercise.muscles].sort(), key).toEqual([...muscles].sort());
      expect(exercise.targetMuscles, key).not.toMatch(/undefined|^$/);
      expect(exercise.cues, key).toHaveLength(3);
      expect(exercise.description, key).toMatch(/\.$/);
    }
    for (const exercise of rigs) {
      expect(exercise.shownWith, exercise.id).toBeTruthy();
      expect(Array.isArray(exercise.openPoints), exercise.id).toBe(true);
    }
  });
  it("documents every exercise and variant", () => {
    const text = readFileSync(resolve(process.cwd(), "../docs/movement-coverage.md"), "utf8");
    for (const { key, entry } of entries) expect(text).toContain(`| \`${key}\` | \`${entry.visualization_id}\` |`);
  });
});

describe("articulated movements", () => {
  for (const exercise of rigs) {
    describe(exercise.id, () => {
      const scale = exercise.rig.scale ?? 0.8;
      const frames = steps.map((t) => rigJoints(exercise, t));
      const pairs = exercise.view === "side"
        ? [["hip", "waist", BODY.torso / 2], ["waist", "shoulder", BODY.torso / 2], ["hip", "knee", BODY.thigh], ["knee", "ankle", BODY.shank], ["shoulder", "elbow", BODY.upperArm], ["elbow", "hand", BODY.forearm], ["farHip", "farKnee", BODY.thigh], ["farKnee", "farAnkle", BODY.shank], ["farShoulder", "farElbow", BODY.upperArm], ["farElbow", "farHand", BODY.forearm]]
        : ["R", "L"].flatMap((side) => [["shoulder", "elbow", BODY.upperArm], ["elbow", "hand", BODY.forearm], ["hip", "knee", BODY.thigh], ["knee", "ankle", BODY.shank]]
          .map(([a, b, length]) => [a + side, b + side, length]));

      it("keeps limb lengths at every position", () => {
        for (const joints of frames) {
          for (const [a, b, length] of pairs) {
            if (joints[a] && joints[b]) expect(distance(joints[a], joints[b]), `${a}-${b}`).toBeCloseTo(length * scale, 6);
          }
        }
      });
      it("moves smoothly from a distinct start to the target", () => {
        const travel = (a, b) => Math.max(...Object.keys(a).map((name) => distance(a[name], b[name])));
        expect(travel(frames[0], frames.at(-1))).toBeGreaterThan(10);
        for (let i = 1; i < frames.length; i++) expect(travel(frames[i - 1], frames[i])).toBeLessThan(8);
      });
      it("stays on the canvas and above the floor", () => {
        for (const joints of frames) {
          for (const [name, [x, y]] of Object.entries(joints)) {
            expect(x, name).toBeGreaterThan(4);
            expect(x, name).toBeLessThan(396);
            expect(y, name).toBeGreaterThan(name === "head" ? BODY.headRadius * scale : 4);
            expect(y, name).toBeLessThanOrEqual(284);
          }
        }
      });
      it("draws start, middle and target with target outline and muscle marking", () => {
        for (const position of [0, 0.5, 1]) {
          const tones = exerciseGeometry(exercise, position).layers.map((layer) => layer.tone);
          expect(tones).toEqual(expect.arrayContaining(["figure", "ghost", "muscle", "ink"]));
          const { container, unmount } = render(<MovementFigure exercise={exercise} position={position} />);
          expect(container.innerHTML).not.toMatch(/NaN|undefined|null/);
          expect(container.querySelector("svg")).toHaveAccessibleName(new RegExp(exercise.name));
          unmount();
        }
      });
    });
  }
  it("rejects unreachable hands, unknown joints and invalid progress", () => {
    const press = byId.get("bench-press");
    const change = (rig) => ({ ...press, rig: { ...press.rig, ...rig } });
    expect(() => exerciseGeometry(change({ end: { arm: { target: [390, 20] } } }), 1)).toThrow(/reach/);
    expect(() => exerciseGeometry(change({ front: [["bar", ["tail"]]] }), 0)).toThrow(/Unknown joint/);
    expect(() => exerciseGeometry(change({ front: [["rocket", ["hand"]]] }), 0)).toThrow(/Unknown equipment/);
    expect(() => exerciseGeometry(press, NaN)).toThrow(TypeError);
  });
});

import { describe, expect, it } from "vitest";
import { displaySessions, sessionShape } from "./mixedDayDisplay.js";

describe("mixed session display", () => {
  it("uses the same outline, filled and free rules for planned and recorded sessions", () => {
    expect(sessionShape({ sport: "strength", sets: [] }, false)).toBe("outline");
    expect(sessionShape({ sport: "strength", sets: [{ recorded_name: "Kniebeuge" }] }, true)).toBe("outline");
    expect(sessionShape({ sport: "strength", sets: [{ reps: 8 }] }, true)).toBe("filled");
    expect(sessionShape({ sport: "strength", sets: [{ reps: 8 }, { load: { value: 80 }, rir: 2 }] }, true)).toBe("outline");
    expect(sessionShape({ sport: "strength", sets: [{ load: { value: 80 }, rir: 2 }] }, true)).toBe("outline");
    expect(sessionShape({ sport: "cycling", sets: [] }, true)).toBe("outline");
    expect(sessionShape({ sport: "cycling", duration_min: 45, sets: [] }, true)).toBe("filled");
    expect(sessionShape({ sport: "other", sets: [] }, true)).toBe("free");
    expect(sessionShape({ sport: "other", duration_min: 30, sets: [] }, true)).toBe("filled");
  });

  it("shows a begun squat and a separate empty activity without counting either as done", () => {
    const sessions = displaySessions([], [{ source: "v2", data: { sessions: [
      { session_id: "gym", sport: "strength", sets: [{ recorded_name: "Kniebeuge" }] },
      { session_id: "other", sport: "other", sets: [] },
    ] } }], null);
    expect(sessions).toMatchObject([
      { title: "Krafttraining", state: "Begonnen", shape: "outline", action: "Weiter eintragen",
        exercises: [{ name: "Kniebeuge", text: "noch keine Sätze eingetragen" }] },
      { title: "Aktivität", shape: "free", summary: "Noch nichts eingetragen" },
    ]);
  });

  it("renders equivalent recorded v1 and v2 exercises with the same shape and text", () => {
    const old = displaySessions([], [{ source: "legacy", legacy_id: 1, data: { gym: { done: true,
      sets: [{ exercise: "Kniebeuge", reps: 8, load: 80 }] } } }], null)[0];
    const modern = displaySessions([], [{ source: "v2", data: { sessions: [
      { session_id: "x", sport: "strength", sets: [{ recorded_name: "Kniebeuge", reps: 8,
        load: { value: 80, unit: "kg" } }] },
    ] } }], null)[0];
    expect(old.shape).toBe(modern.shape);
    expect(old.exercises).toEqual(modern.exercises);
  });

  it("groups successive loads and shows only sets with repetitions", () => {
    const show = (sets) => displaySessions([], [{ source: "v2", data: { sessions: [
      { session_id: "x", sport: "strength", sets: sets.map((set) => ({ recorded_name: "Presse", ...set })) },
    ] } }], null)[0];
    expect(show([{ reps: 10, load: { value: 60, unit: "kg" } },
      ...[8, 8, 7].map((reps) => ({ reps, load: { value: 80, unit: "kg" } })),
      { load: { value: 90, unit: "kg" }, rir: 2 }])).toMatchObject({
      shape: "outline", state: "4 von 5 Sätzen", action: "Weiter eintragen",
      exercises: [{ name: "Presse", text: "60 kg × 10 · 80 kg × 8, 8, 7" }],
    });
    expect(show([8, 8, 8].map((reps) => ({ reps, load: { value: 80, unit: "lb" } })))).toMatchObject({
      shape: "filled", state: "Erledigt", action: "Bearbeiten",
      exercises: [{ text: "3 × 8, 80 lb" }],
    });
    expect(show([8, 8, 8].map((reps) => ({ reps })))).toMatchObject({
      exercises: [{ text: "3 × 8" }],
    });
    expect(show([{ reps: 10, load: { value: 60, unit: "lb" } },
      { reps: 8, load: { value: 60, unit: "kg" } },
      { reps: 7 }, { reps: 6, load: { value: 80 } }])).toMatchObject({
      exercises: [{ text: "60 lb × 10 · 60 kg × 8 · 7 · 80 × 6" }],
    });
    expect(show([{ rir: 2 }, { load: { value: 30, unit: "kg" } }])).toMatchObject({
      state: "Begonnen", shape: "outline", action: "Weiter eintragen",
    });
  });

  it("treats a completed legacy session as done even without recorded sets", () => {
    expect(displaySessions([], [{ source: "legacy", data: { gym: { done: true, sets: [] } } }], null)[0])
      .toMatchObject({ shape: "filled", state: "Erledigt", action: "Bearbeiten" });
  });

  it("accepts missing or unexpected legacy fields and formats numeric strings", () => {
    const plan = (data) => ({ source: "legacy", data });
    const actual = (data) => ({ source: "legacy", data });
    for (const data of [{}, { gym: { planned: true } }, { gym: { planned: true, targets: null } },
      { gym: { planned: true, targets: {} } }, { ride: { planned: true } }, { ride: { planned: true, targets: null } }]) {
      expect(() => displaySessions([plan(data)], [], null)).not.toThrow();
    }
    for (const data of [{}, { gym: { done: true } }, { gym: { done: true, sets: [null] } },
      { ride: { done: true } }, { ride: { done: true, duration_min: "90", NP_W: "174", RPE: "5" } }]) {
      expect(() => displaySessions([], [actual(data)], null)).not.toThrow();
    }
    expect(displaySessions([], [actual({ ride: { done: true, duration_min: "90", NP_W: "174", RPE: "5" } })], null)[0].summary)
      .toBe("90 min, 174 W NP, RPE 5");
    expect(displaySessions([plan({ ride: { planned: true, targets: { duration_min: "75", NP_W: "210" } } })], [], null)[0].summary)
      .toBe("75 min, 210 W");
    expect(displaySessions([], [actual({ gym: { done: true, volume_kg: "7580", RPE: "7",
      sets: [{ exercise: "Presse", reps: "8", load: "80" }] } })], null)[0].summary)
      .toBe("1 Satz, 7.580 kg, RPE 7");
  });

  it("provides comparable summaries for recorded v2 sessions and avoids duplicate partial counts", () => {
    const ride = { source: "v2", data: { sessions: [{ session_id: "r", sport: "cycling", duration_min: 90,
      measured: { NP_W: 174, RPE: 5 }, sets: [] }] } };
    expect(displaySessions([], [ride], null)[0].summary).toBe("90 min, 174 W NP, RPE 5");
    const gym = { source: "v2", data: { sessions: [{ session_id: "g", sport: "strength",
      measured: { RPE: 7 }, sets: [{ recorded_name: "Presse", reps: 8,
        load: { value: 80, unit: "kg", convention: "total" } }] }] } };
    expect(displaySessions([], [gym], null)[0].summary).toBe("1 Satz, 640 kg, RPE 7");
    gym.data.sessions[0].sets.push({ recorded_name: "Presse" });
    expect(displaySessions([], [gym], null)[0]).toMatchObject({ state: "1 von 2 Sätzen", summary: "RPE 7" });
  });
});

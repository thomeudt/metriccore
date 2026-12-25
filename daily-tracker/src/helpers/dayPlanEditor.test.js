import { describe, expect, it } from "vitest";
import { lastMatchingTargets, newDayPlan } from "./dayPlanEditor.js";

describe("day plan drafts", () => {
  it("uses the weekly template and existing macro targets without inventing preferences", () => {
    const draft = newDayPlan("2026-03-02", {
      training_day: { template: { session: "Upper A", notes: "Leicht" } },
      nutrition: { targets: { protein_g: [150, 170], carbs_g: [200, 250], fat_g: [70, 90] } },
    });
    expect(draft).toMatchObject({
      status: "planned", gym: { planned: true, session_type: "Upper A" },
      ride: { planned: false, targets: { NP_W: 0 } },
      nutrition: { day_targets: { protein_g: 150, carbs_g: 200, fat_g: 70, notes: "" } },
      plan_notes: "Leicht",
    });
  });

  it("preserves different consecutive weights and repetitions when copying a workout", () => {
    const entries = [{ date: "2026-02-20", data: {
      date: "2026-02-20", gym: { done: true, session_type: "Upper A", sets: [
        { exercise: "Rudern", load: 40, reps: 8 },
        { exercise: "Rudern", load: 40, reps: 8 },
        { exercise: "Rudern", load: 35, reps: 10 },
        { exercise: "Rudern", load: 35, reps: 9 },
      ] },
    } }];
    expect(lastMatchingTargets(entries, "Upper A", "2026-03-02")).toEqual([
      { exercise: "Rudern", sets: "2x8", load: "40", RIR: "", tempo: "" },
      { exercise: "Rudern", sets: "1x10", load: "35", RIR: "", tempo: "" },
      { exercise: "Rudern", sets: "1x9", load: "35", RIR: "", tempo: "" },
    ]);
  });

  it("uses the template type when the session name alone does not identify a sport", () => {
    const plan = newDayPlan("2026-03-02", {
      training_day: { template: { type: "Gym", session: "A" } },
    });
    expect(plan.gym).toMatchObject({ planned: true, session_type: "A" });
    expect(plan.ride.planned).toBe(false);
  });
});

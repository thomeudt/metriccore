import { describe, expect, it } from "vitest";
import { actualsByDate, displayDay } from "./dayPlanDisplay.js";

const template = { type: "Gym", session: "Upper A", notes: "Vorlage" };
const plan = {
  gym: { planned: false, session_type: "Gym", targets: [{ exercise: "Rudern" }] },
  ride: { planned: false, type: "Z2", targets: { duration_min: 0, NP_W: 0 } },
  plan_notes: "Pause",
};

describe("daily plan display precedence", () => {
  it("uses a saved rest day instead of the weekly template", () => {
    const result = displayDay(template, plan, null, true);
    expect(result).toMatchObject({ title: "Ruhetag", gym: false, ride: false, notes: "Pause" });
  });

  it("uses the saved plan in preference to the template", () => {
    const result = displayDay(template, {
      ...plan, gym: { ...plan.gym, planned: true, session_type: "Lower" },
    }, null, true);
    expect(result).toMatchObject({ title: "Lower", gym: true, details: ["Rudern"] });
  });

  it("uses completed training in preference to a saved plan", () => {
    const result = displayDay(template, plan, { ride: { done: true, type: "Rennen" } }, true);
    expect(result).toMatchObject({ title: "Rennen", gym: false, ride: true, rideDone: true });
  });

  it("does not show a template when saved plans are unavailable", () => {
    expect(displayDay(template, null, null, false)).toMatchObject({ title: "", gym: false });
  });

  it("retains completed sessions across multiple entries on a date", () => {
    const data = actualsByDate([
      { date: "2026-03-02", data: { gym: { done: true } } },
      { date: "2026-03-02", data: { gym: { done: false }, ride: { done: true } } },
    ]).get("2026-03-02");
    expect(data.gym.done).toBe(true);
    expect(data.ride.done).toBe(true);
  });

  it("accepts partial legacy plans and numeric strings", () => {
    expect(displayDay(null, { ride: { planned: true, targets: { duration_min: "75", NP_W: "210" } } }, {}, true))
      .toMatchObject({ title: "Fahrt", details: ["Fahrt · 75 min · 210 W"] });
    for (const value of [{ gym: { planned: true } }, { gym: { planned: true, targets: null } },
      { gym: { planned: true, targets: {} } }, { ride: { planned: true, targets: null } }]) {
      expect(() => displayDay(null, value, {}, true)).not.toThrow();
    }
  });
});

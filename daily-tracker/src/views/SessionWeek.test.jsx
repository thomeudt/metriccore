import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getWeekDates } from "../helpers/format.js";
import SessionWeek from "./SessionWeek.jsx";

const date = "2026-01-05";
const actual = { date, source: "v2", legacy_id: null, revision: 1,
  data: { version: "DAILY_ACTUALS v2", date, sessions: [
    { session_id: "gym", sport: "strength", sets: [{ set_id: "set", recorded_name: "Kniebeuge" }] },
    { session_id: "other", sport: "other", sets: [] },
  ] } };
const plan = { date, source: "v2", legacy_id: null, revision: 1,
  data: { version: "DAY_PLAN v2", date, sessions: [
    { session_id: "plan", sport: "strength", objective: "Krafttraining", exercises: [] },
  ] } };

function week(from, plans = [], actuals = [], template = null) {
  const dates = getWeekDates(from);
  return { from: dates[0], to: dates[6], plans, actuals,
    byDate: Object.fromEntries(dates.map((day) => [day, template ? { training_day: { template } } : null])) };
}
function getWeek(data) {
  return vi.fn(async () => data);
}

it("shows begun strength and a separate free activity and opens the selected session", async () => {
  const onStartEntry = vi.fn();
  const getJson = getWeek(week(date, [], [actual]));
  render(<SessionWeek date={date} getJson={getJson} onStartEntry={onStartEntry} onOpenDailyPlan={vi.fn()} />);
  const gym = (await screen.findByRole("heading", { name: "Krafttraining" })).closest("section");
  expect(within(gym).getByText("Begonnen")).toBeVisible();
  expect(within(gym).getByText("Kniebeuge")).toBeVisible();
  expect(within(gym).getByText("noch keine Sätze eingetragen")).toBeVisible();
  expect(gym.querySelector(".shape-gym")).not.toHaveClass("is-done");
  fireEvent.click(within(gym).getByRole("button", { name: "Weiter eintragen" }));
  expect(onStartEntry).toHaveBeenCalledWith(date, "gym", "gym");
  const other = screen.getByRole("heading", { name: "Aktivität" }).closest("section");
  expect(within(other).getByText("Noch nichts eingetragen")).toBeVisible();
  expect(other.querySelector(".shape-none")).not.toBeNull();
  expect(document.body.textContent).not.toMatch(/2026-01-05|strength|Gespeicherte Einheiten|\\bgym\\b/);
  expect(getJson).toHaveBeenCalledTimes(1);
});

it("opens the right planned session and plan editor", async () => {
  const onStartEntry = vi.fn(), onOpenDailyPlan = vi.fn();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [plan]))}
    onStartEntry={onStartEntry} onOpenDailyPlan={onOpenDailyPlan} />);
  fireEvent.click(await screen.findByRole("button", { name: "Training starten" }));
  expect(onStartEntry).toHaveBeenCalledWith(date, "gym", "plan");
  fireEvent.click(screen.getByRole("button", { name: "Plan bearbeiten" }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date, { source: "v2", sessionId: "plan" });
});

it("edits the linked plan for the selected actual session", async () => {
  const linked = structuredClone(actual);
  linked.data.sessions[0].planned_session_id = "plan";
  const onOpenDailyPlan = vi.fn();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [plan], [linked]))}
    onStartEntry={vi.fn()} onOpenDailyPlan={onOpenDailyPlan} />);
  const gym = (await screen.findByRole("heading", { name: "Krafttraining" })).closest("section");
  fireEvent.click(within(gym).getByRole("button", { name: "Plan bearbeiten" }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date, { source: "v2", sessionId: "plan" });
});
it("shows a v1 day with its previous card and direct action", async () => {
  const old = { date, source: "legacy", legacy_id: 7, revision: "x", data: {
    date, gym: { done: true, session_type: "Kraft", sets: [{ exercise: "Presse", reps: 8, load: 40 }] },
  } };
  const onStartEntry = vi.fn();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [], [old]))} onStartEntry={onStartEntry} />);
  fireEvent.click(await screen.findByRole("button", { name: "Bearbeiten" }));
  expect(onStartEntry).toHaveBeenCalledWith(date, "gym", null);
});

it("shows no-plan and rest states without treating missing data as a load failure", async () => {
  const onOpenDailyPlan = vi.fn();
  const { unmount } = render(<SessionWeek date={date} getJson={getWeek(week(date))} onOpenDailyPlan={onOpenDailyPlan} />);
  expect(await screen.findByRole("heading", { name: "Nichts geplant" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Training planen" }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date, undefined);
  unmount();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [], [], { type: "Rest", session: "Rest" }))} />);
  expect(await screen.findByRole("heading", { name: "Ruhetag" })).toBeVisible();
});

it("shows plan notes and overrides without repeating a visible planned workout", async () => {
  const legacyPlan = { date, source: "legacy", legacy_id: null, revision: 1,
    data: { date, ride: { planned: true, type: "Grundlage", targets: null }, plan_notes: "Locker fahren" } };
  const old = { date, source: "legacy", legacy_id: 7, revision: "x",
    data: { date, gym: { done: true, session_type: "Krafttraining", sets: [] } } };
  const data = week(date, [legacyPlan], [old]);
  data.byDate[date] = { override: { type: "Anpassung", notes: "Mehr Erholung" } };
  render(<SessionWeek date={date} getJson={getWeek(data)} />);
  expect(await screen.findByRole("heading", { name: "Grundlage" })).toBeVisible();
  expect(screen.queryByText(/Geplant war:/)).not.toBeInTheDocument();
  expect(screen.getByText(/Plananpassung.*Mehr Erholung/)).toBeVisible();
  fireEvent.click(screen.getByText("Hinweis"));
  expect(screen.getByText("Locker fahren")).toBeVisible();
});

it("describes a different planned workout when its own card is not shown", async () => {
  const legacyPlan = { date, source: "legacy", legacy_id: null, revision: 1,
    data: { date, gym: { planned: true, session_type: "Upper A", targets: [] } } };
  const old = { date, source: "legacy", legacy_id: 7, revision: "x",
    data: { date, gym: { done: true, session_type: "Lower B", sets: [] } } };
  render(<SessionWeek date={date} getJson={getWeek(week(date, [legacyPlan], [old]))} />);
  expect(await screen.findByText("Geplant war: Upper A")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Upper A" })).not.toBeInTheDocument();
});

it("shows a weekly-template note when no daily plan exists", async () => {
  render(<SessionWeek date={date} getJson={getWeek(week(date, [], [],
    { type: "Ride", session: "Z2", notes: "Ruhig bleiben" }))} />);
  fireEvent.click(await screen.findByText("Hinweis"));
  expect(screen.getByText("Ruhig bleiben")).toBeVisible();
});

it("shows a v2 planned ride and its note without claiming a matched workout differs", async () => {
  const ridePlan = { date, source: "v2", legacy_id: null, revision: 1,
    data: { version: "DAY_PLAN v2", date, notes: "Locker fahren", sessions: [
      { session_id: "ride-plan", sport: "cycling", duration_min: 75, objective: "Grundlage", exercises: [] },
    ] } };
  const rideActual = { date, source: "v2", legacy_id: null, revision: 1,
    data: { version: "DAILY_ACTUALS v2", date, sessions: [
      { session_id: "ride", planned_session_id: "ride-plan", sport: "cycling", duration_min: 90,
        measured: { NP_W: 174, RPE: 5 }, sets: [] },
    ] } };
  const { unmount } = render(<SessionWeek date={date} getJson={getWeek(week(date, [ridePlan]))} />);
  expect(await screen.findByText("75 min")).toBeVisible();
  fireEvent.click(screen.getByText("Hinweis"));
  expect(screen.getByText("Locker fahren")).toBeVisible();
  unmount();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [ridePlan], [rideActual]))} />);
  expect(await screen.findByText("90 min, 174 W NP, RPE 5")).toBeVisible();
  expect(screen.queryByText(/Geplant war:/)).not.toBeInTheDocument();
});

it.each([
  ["2026-01-04", "Nicht erfasst", "Nachtragen"],
  ["2026-01-05", "Heute", "Training starten"],
  ["2026-01-06", "Geplant", "Plan bearbeiten"],
])("offers the appropriate action for a planned session on %s", async (selected, status, action) => {
  const selectedPlan = { ...plan, date: selected, data: { ...plan.data, date: selected } };
  const onStartEntry = vi.fn(), onOpenDailyPlan = vi.fn();
  render(<SessionWeek date={date} initialDate={selected} getJson={getWeek(week(selected, [selectedPlan]))}
    onStartEntry={onStartEntry} onOpenDailyPlan={onOpenDailyPlan} />);
  const card = (await screen.findByRole("heading", { name: "Krafttraining" })).closest("section");
  expect(within(card).getByText(status)).toBeVisible();
  fireEvent.click(within(card).getByRole("button", { name: action }));
  if (selected > date) expect(onOpenDailyPlan).toHaveBeenCalledWith(selected, { source: "v2", sessionId: "plan" });
  else expect(onStartEntry).toHaveBeenCalledWith(selected, "gym", "plan");
});

it.each([
  ["2026-01-04", "Nicht erfasst", "Nachtragen"],
  ["2026-01-05", "Heute", "Training starten"],
  ["2026-01-06", "Geplant", "Plan bearbeiten"],
])("renders a legacy planned ride on %s", async (selected, status, action) => {
  const legacyPlan = { date: selected, source: "legacy", legacy_id: null, revision: 1,
    data: { date: selected, ride: { planned: true, type: "Grundlagenausfahrt",
      targets: { duration_min: 75, NP_W: 210 } } } };
  render(<SessionWeek date={date} initialDate={selected} getJson={getWeek(week(selected, [legacyPlan]))}
    onStartEntry={vi.fn()} onOpenDailyPlan={vi.fn()} />);
  const card = (await screen.findByRole("heading", { name: "Grundlagenausfahrt" })).closest("section");
  expect(within(card).getByText(status)).toBeVisible();
  expect(within(card).getByText("75 min, 210 W")).toBeVisible();
  expect(within(card).getByRole("button", { name: action })).toBeVisible();
});

it.each([["2026-01-04", false], ["2026-01-05", false], ["2026-01-05", true]])(
  "offers sport selection for free and rest days (%s, rest: %s)", async (selected, rest) => {
    const onStartEntry = vi.fn();
    const template = rest ? { type: "Rest", session: "Rest" } : null;
    render(<SessionWeek date={date} initialDate={selected} getJson={getWeek(week(selected, [], [], template))}
      onStartEntry={onStartEntry} onOpenDailyPlan={vi.fn()} />);
    const card = (await screen.findByRole("heading", { name: rest ? "Ruhetag" : "Nichts geplant" })).closest("section");
    fireEvent.click(within(card).getByRole("button", { name: "Training eintragen" }));
    fireEvent.click(within(card).getByRole("button", { name: "Rad" }));
    expect(onStartEntry).toHaveBeenCalledWith(selected, "ride");
    expect(!!within(card).queryByRole("button", { name: "Training planen" })).toBe(!rest);
  });

it("offers planning as the main action for a future free day and clears loading placeholders", async () => {
  const onOpenDailyPlan = vi.fn();
  render(<SessionWeek date={date} initialDate="2026-01-06" getJson={getWeek(week(date))}
    onStartEntry={vi.fn()} onOpenDailyPlan={onOpenDailyPlan} />);
  const card = (await screen.findByRole("heading", { name: "Nichts geplant" })).closest("section");
  expect(within(card).getByRole("button", { name: "Training planen" })).toHaveClass("primary");
  expect(within(card).queryByRole("button", { name: "Training eintragen" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Plan wird geladen/)).not.toBeInTheDocument();
  expect(document.querySelectorAll(".week-title")[1]).toHaveTextContent("Nichts geplant");
});

it("reports failed loads without presenting the week as empty", async () => {
  render(<SessionWeek date={date} getJson={vi.fn().mockRejectedValue(new Error("offline"))} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  expect(screen.queryByText("Nichts geplant")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Woche erneut laden" })).toBeEnabled();
});

it("opens multiple stored legacy records by their individual identity", async () => {
  const make = (id) => ({ date, source: "legacy", legacy_id: id, revision: `revision-${id}`,
    data: { date, gym: { done: true, sets: [{ exercise: "Presse", reps: 8 }] } } });
  const onEditLegacy = vi.fn();
  render(<SessionWeek date={date} getJson={getWeek(week(date, [], [make(1), make(2)]))}
    onStartEntry={vi.fn()} onEditLegacy={onEditLegacy} />);
  const buttons = await screen.findAllByRole("button", { name: "Bearbeiten" });
  fireEvent.click(buttons[1]);
  expect(onEditLegacy).toHaveBeenCalledWith(expect.objectContaining({ id: 2, revision: "revision-2" }), "gym");
});

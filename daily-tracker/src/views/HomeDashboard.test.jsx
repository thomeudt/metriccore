import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import HomeDashboard from "./HomeDashboard.jsx";
import PlanView from "./PlanView.jsx";
import { getWeekDates } from "../helpers/format.js";

vi.mock("../components/PlanSelector.jsx", () => ({ default: () => null }));

it("loads at most four requests per week change and reuses a cached mixed week", async () => {
  const date = "2026-03-02";
  const getJson = vi.fn(async (path) => {
    const params = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("/v2/sessions/week?")) {
      const from = params.get("from"), dates = getWeekDates(from);
      const plans = from === date ? [{ date, source: "v2", legacy_id: null, revision: 1,
        data: { version: "DAY_PLAN v2", date, sessions: [
          { session_id: "one", sport: "strength", exercises: [] },
        ] } }] : [];
      return { from, to: dates[6], plans, actuals: [],
        byDate: Object.fromEntries(dates.map((day) => [day, null])) };
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const limit = Number(params.get("limit")), offset = Number(params.get("offset"));
      return { kind: "actual", items: [], pagination: {
        limit, offset, total: 0, hasMore: false, nextOffset: null,
      } };
    }
    if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
    return null;
  });

  render(<HomeDashboard date={date} getJson={getJson} onStartEntry={vi.fn()} />);
  await screen.findByRole("heading", { name: "Krafttraining" });
  await waitFor(() => expect(getJson).toHaveBeenCalledWith("/exercises"));
  getJson.mockClear();
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: "Nächste Woche" }));
  await screen.findByRole("heading", { name: "Nichts geplant" });
  await waitFor(() => expect(getJson).toHaveBeenCalledWith(expect.stringContaining("/checkin/status?date=2026-03-09")));
  expect(getJson.mock.calls.length).toBeLessThanOrEqual(4);
  expect(getJson.mock.calls.filter(([path]) => path.startsWith("/v2/sessions/week?"))).toHaveLength(1);
  expect(getJson.mock.calls.every(([path]) => !path.startsWith("/actuals") && !path.startsWith("/daily-plans"))).toBe(true);
  getJson.mockClear();
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: "Vorige Woche" }));
  await screen.findByRole("heading", { name: "Krafttraining" });
  await waitFor(() => expect(getJson).toHaveBeenCalledWith(expect.stringContaining("/checkin/status?date=2026-03-02")));
  expect(getJson.mock.calls.length).toBeLessThanOrEqual(4);
  expect(getJson.mock.calls.some(([path]) => path.startsWith("/v2/sessions/week?"))).toBe(false);
});

it("shows the same masterplan template for each weekday on Heute and Plan", async () => {
  const date = "2026-03-02", dates = getWeekDates(date);
  const titles = ["Upper A", "Z2 Easy", "Ruhetag", "Lower B", "Ride", "Push", "Rest"];
  const getJson = vi.fn(async (path) => {
    const params = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("/v2/sessions/week?")) return { from: dates[0], to: dates[6], plans: [], actuals: [],
      byDate: Object.fromEntries(dates.map((day, index) => [day, { training_day: {
        template: { session: titles[index] },
      } }])) };
    if (path.startsWith("/v2/sessions/timeline?")) return { kind: "actual", items: [], pagination: {
      limit: Number(params.get("limit")), offset: Number(params.get("offset")), total: 0, hasMore: false, nextOffset: null,
    } };
    if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
    return null;
  });

  const home = render(<HomeDashboard date={date} getJson={getJson} />);
  await screen.findByRole("heading", { name: "Upper A" });
  const homeTitles = [...home.container.querySelectorAll(".week-title")].map((node) => node.textContent);
  home.unmount();
  const plan = render(<PlanView date={date} getJson={getJson} />);
  await screen.findByRole("heading", { name: "Diese Woche" });
  const planTitles = [...plan.container.querySelectorAll(".plan-week li")].map((node) => node.children[2].textContent);
  expect(homeTitles).toEqual(planTitles);
  expect(planTitles).toEqual(["Upper A", "Z2 Easy", "Ruhetag", "Lower B", "Ride", "Push", "Ruhetag"]);
});

it("shows a completed legacy strength session filled even without set values", async () => {
  const date = "2026-03-02", dates = getWeekDates(date);
  const old = { date, source: "legacy", legacy_id: 7, revision: "a".repeat(64), data: {
    date, gym: { done: true, session_type: "Krafttraining", sets: [{ exercise: "Presse", reps: "", load: "" }] },
  } };
  const getJson = vi.fn(async (path) => {
    const params = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("/v2/sessions/week?")) return { from: dates[0], to: dates[6], plans: [], actuals: [old],
      byDate: Object.fromEntries(dates.map((day) => [day, null])) };
    if (path.startsWith("/v2/sessions/timeline?")) return { kind: "actual", items: [], pagination: {
      limit: Number(params.get("limit")), offset: Number(params.get("offset")), total: 0, hasMore: false, nextOffset: null,
    } };
    if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
    return null;
  });
  const home = render(<HomeDashboard date={date} getJson={getJson} onEditLegacy={vi.fn()} />);
  await screen.findByRole("heading", { name: "Krafttraining" });
  const shapes = home.container.querySelectorAll(".shape-gym");
  expect(shapes.length).toBeGreaterThan(0);
  shapes.forEach((shape) => expect(shape).toHaveClass("is-done"));
  expect(screen.getByRole("button", { name: "Bearbeiten" })).toBeVisible();
  home.unmount();
  const plan = render(<PlanView date={date} getJson={getJson} />);
  await screen.findByRole("heading", { name: "Diese Woche" });
  expect(plan.container.querySelector(".plan-week .shape-gym")).toHaveClass("is-done");
});

it("keeps Heute visible for a partial legacy ride plan", async () => {
  const date = "2026-03-02", dates = getWeekDates(date);
  const old = { date, source: "legacy", legacy_id: null, revision: 1,
    data: { date, ride: { planned: true, type: "Grundlage", targets: { duration_min: "75", NP_W: "210" } } } };
  const getJson = vi.fn(async (path) => {
    if (path.startsWith("/v2/sessions/week?")) return { from: dates[0], to: dates[6], plans: [old], actuals: [],
      byDate: Object.fromEntries(dates.map((day) => [day, null])) };
    if (path.startsWith("/v2/sessions/timeline?")) return { kind: "actual", items: [], pagination: {
      limit: 100, offset: 0, total: 0, hasMore: false, nextOffset: null,
    } };
    if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
    return null;
  });
  render(<HomeDashboard date={date} getJson={getJson} />);
  expect(await screen.findByRole("heading", { name: "Grundlage" })).toBeVisible();
  expect(screen.getByText("75 min, 210 W")).toBeVisible();
});

it("keeps multiple legacy entries separate on Heute and opens the selected entry", async () => {
  const date = "2026-03-02", dates = getWeekDates(date);
  const actuals = [1, 2].map((id) => ({ date, source: "legacy", legacy_id: id, revision: "a".repeat(64), data: {
    date, gym: { done: true, session_type: `Kraft ${id}`, sets: [{ exercise: "Presse", reps: 8 }] },
  } }));
  const getJson = vi.fn(async (path) => {
    const params = new URLSearchParams(path.split("?")[1]);
    if (path.startsWith("/v2/sessions/week?")) return { from: dates[0], to: dates[6], plans: [], actuals,
      byDate: Object.fromEntries(dates.map((day) => [day, null])) };
    if (path.startsWith("/v2/sessions/timeline?")) return { kind: "actual", items: [], pagination: {
      limit: Number(params.get("limit")), offset: Number(params.get("offset")), total: 0, hasMore: false, nextOffset: null,
    } };
    if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
    return null;
  });
  const onEditLegacy = vi.fn();
  render(<HomeDashboard date={date} getJson={getJson} onStartEntry={vi.fn()} onEditLegacy={onEditLegacy} />);
  const second = (await screen.findByRole("heading", { name: "Kraft 2" })).closest("section");
  expect(screen.getByRole("heading", { name: "Kraft 1" })).toBeVisible();
  fireEvent.click(within(second).getByRole("button", { name: "Bearbeiten" }));
  expect(onEditLegacy).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }), "gym");
});

import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SessionWeek from "./SessionWeek.jsx";
import HomeDashboard from "./HomeDashboard.jsx";

const date = "2026-03-02";
const legacyDate = "2026-03-03";
const plan = { date, source: "v2", revision: 1, legacy_id: null,
  data: { version: "DAY_PLAN v2", date, sessions: [
    { session_id: "p1", sport: "strength", exercises: [] },
    { session_id: "p2", sport: "strength", exercises: [] },
  ] } };
const actual = { date, source: "v2", revision: 2, legacy_id: null,
  data: { version: "DAILY_ACTUALS v2", date, sessions: [
    { session_id: "a1", sport: "strength", sets: [{ set_id: "s" }] },
  ] } };
const legacyPlan = { date: legacyDate, source: "legacy", legacy_id: null, revision: 1, data: {} };
const legacyActual = { date: legacyDate, source: "legacy", legacy_id: 1, revision: "x", data: {} };

function page(kind, items, offset, total, nextOffset) {
  return { kind, items, pagination: {
    limit: 100, offset, total, nextOffset, hasMore: nextOffset !== null,
  } };
}

it("shows mixed weeks, loads all pages and opens the correct editor", async () => {
  const getJson = vi.fn(async (path) => {
    const query = new URLSearchParams(path.split("?")[1]);
    const kind = query.get("kind");
    const offset = Number(query.get("offset"));
    if (kind === "plan") return offset === 0 ? page(kind, [plan], 0, 2, 1) : page(kind, [legacyPlan], 1, 2, null);
    return page(kind, [actual, legacyActual], 0, 2, null);
  });
  const onOpenV2 = vi.fn();
  const onOpenHistory = vi.fn();
  const onOpenDailyPlan = vi.fn();
  const onStartEntry = vi.fn();
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={onOpenV2}
    onOpenHistory={onOpenHistory} onOpenDailyPlan={onOpenDailyPlan} onStartEntry={onStartEntry} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  expect(within(day).getByText("Gespeicherte Einheiten: 2 geplant · 1 erfasst.")).toBeInTheDocument();
  expect(screen.getByText("Gespeicherte Einheiten diese Woche: Mindestens 2 geplant · Mindestens 1 erfasst.")).toBeInTheDocument();
  expect(within(day).getAllByRole("heading", { name: "strength" })).toHaveLength(3);
  expect(within(day).getByText(/Wdh. unbekannt/)).toBeInTheDocument();
  fireEvent.click(within(day).getByRole("button", { name: `Training für ${date} erfassen` }));
  expect(onStartEntry).toHaveBeenCalledWith(date);
  fireEvent.click(within(day).getByRole("button", { name: `Tagesplan für ${date} öffnen` }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date);
  const oldDay = screen.getByRole("heading", { name: legacyDate }).closest("section");
  expect(within(oldDay).getByText("Tagesplan vorhanden.")).toBeInTheDocument();
  fireEvent.click(within(oldDay).getByRole("button", { name: `Tagesplan für ${legacyDate} öffnen` }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(legacyDate);
  fireEvent.click(within(oldDay).getByRole("button", { name: "Trainingseintrag im Verlauf öffnen" }));
  expect(onOpenHistory).toHaveBeenCalledOnce();
  expect(getJson).toHaveBeenCalledWith(
    "/v2/sessions/timeline?kind=plan&from=2026-03-02&to=2026-03-08&limit=100&offset=1");
});

it("shows a v1 plan and a v2 actual on the same day", async () => {
  const oldPlan = { ...legacyPlan, date, data: { gym: { planned: true, session_type: "Upper",
    targets: [{ exercise: "Presse", sets: "3x8", load: "40 kg" }] } } };
  const getJson = vi.fn(async (path) => {
    const kind = new URLSearchParams(path.split("?")[1]).get("kind");
    return page(kind, kind === "plan" ? [oldPlan] : [actual], 0, 1, null);
  });
  const onOpenDailyPlan = vi.fn();
  const onStartEntry = vi.fn();
  render(<SessionWeek getJson={getJson} date={date} onOpenDailyPlan={onOpenDailyPlan}
    onStartEntry={onStartEntry} onOpenHistory={vi.fn()} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  expect(within(day).getByText("Presse · 3x8 · 40 kg")).toBeInTheDocument();
  expect(within(day).getByText("Erfasst")).toBeInTheDocument();
  fireEvent.click(within(day).getByRole("button", { name: `Tagesplan für ${date} öffnen` }));
  fireEvent.click(within(day).getByRole("button", { name: `Training für ${date} erfassen` }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date);
  expect(onStartEntry).toHaveBeenCalledWith(date);
});

it("does not display empty days when the week cannot be loaded", async () => {
  const getJson = vi.fn().mockRejectedValue(new Error("offline"));
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={vi.fn()} onOpenHistory={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  expect(screen.queryByText("Kein Tagesplan gespeichert.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Woche erneut laden" })).toBeEnabled();
});

it("opens the versioned overview on the explicit legacy compatibility conflict", async () => {
  const getJson = vi.fn(async (path) => {
    if (path === "/actuals?limit=120&offset=0") {
      throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      return page(kind, kind === "plan" ? [plan] : [actual], 0, 1, null);
    }
    if (path.includes("include_sessions_v2=1") && path.startsWith("/nutrition/summary")) return {
      targets: { protein_g: 160, carbs_g: 250, fat_g: 70 },
      today: { P: 0, C: null, F: 30, kcal: null },
      week_avg: { P: 100, C: null, F: 30, days_count: 2, counts: { P: 2, C: 0, F: 1 } },
    };
    if (path.includes("include_sessions_v2=1") && path.startsWith("/weight/series")) return {
      points: [{ date, weight_kg: 78 }],
    };
    if (path.startsWith("/training/session-summary?")) {
      const interval = { rides: 2, known_duration_min: 45, duration_count: 1,
        np_w: { average: 200, count: 1 }, drift_pct: { average: null, count: 0 },
        rpe: { average: null, count: 0 }, strength_sessions: 1, recorded_sets: 2,
        sets_with_unknown_reps: 1, strength_sessions_without_sets: 0,
        unclassified_sessions: 0, uncertain_legacy_days: 0 };
      return { week: interval, month: interval };
    }
    return {};
  });
  const onStartEntry = vi.fn();
  render(<HomeDashboard getJson={getJson} date={date} onStartEntry={onStartEntry} onOpenHistory={vi.fn()} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  fireEvent.click(within(day).getByRole("button", { name: `Training für ${date} erfassen` }));
  expect(onStartEntry).toHaveBeenCalledWith(date);
  expect(await screen.findByText("Nicht erfasst")).toBeInTheDocument();
  expect(screen.getByText(/100 g Protein \(2 Tage\)/)).toBeInTheDocument();
  expect(screen.getAllByText("200 W (1/2)")).toHaveLength(2);
  expect(screen.getByText(/Unvollständige Satzdaten/)).toBeInTheDocument();
  expect(getJson).toHaveBeenCalledWith(expect.stringContaining("/weight/series?end=2026-03-02&days=30&include_sessions_v2=1"));
});

it("opens the versioned overview when only plans have switched versions", async () => {
  const getJson = vi.fn(async (path) => {
    if (path.startsWith("/daily-plans?")) {
      throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      return page(kind, kind === "plan" ? [plan] : [], 0, kind === "plan" ? 1 : 0, null);
    }
    if (path.startsWith("/actuals?")) return { items: [], pagination: { hasMore: false } };
    return {};
  });
  render(<HomeDashboard getJson={getJson} date={date} onOpenV2={vi.fn()} onOpenHistory={vi.fn()} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  expect(within(day).getAllByRole("heading", { name: "strength" })).toHaveLength(2);
});

it("opens a legacy-only plan in its own editor instead of the v2 editor", async () => {
  const getJson = vi.fn(async (path) => {
    const kind = new URLSearchParams(path.split("?")[1]).get("kind");
    return page(kind, kind === "plan" ? [legacyPlan] : [], 0, kind === "plan" ? 1 : 0, null);
  });

  const onOpenDailyPlan = vi.fn();
  const onOpenV2 = vi.fn();
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={onOpenV2}
    onOpenDailyPlan={onOpenDailyPlan} onOpenHistory={vi.fn()} />);
  const day = (await screen.findByRole("heading", { name: legacyDate })).closest("section");
  fireEvent.click(within(day).getByRole("button", { name: `Tagesplan für ${legacyDate} öffnen` }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(legacyDate);
  expect(within(day).queryByRole("button", { name: `Einheiten für ${legacyDate} öffnen` })).not.toBeInTheDocument();
});

it("shows legacy plan and actual session values alongside v2", async () => {
  const oldPlan = { ...legacyPlan, data: { gym: { planned: true, session_type: "Upper",
    targets: [{ exercise: "Presse", sets: "3x8", load: "40 kg" }] } } };
  const oldActual = { ...legacyActual, data: { gym: { done: true, sets: [{ exercise: "Presse", reps: 8, load: 40 }] } } };
  const getJson = vi.fn(async (path) => {
    const kind = new URLSearchParams(path.split("?")[1]).get("kind");
    return page(kind, kind === "plan" ? [oldPlan] : [oldActual], 0, 1, null);
  });
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={vi.fn()} onOpenHistory={vi.fn()} />);
  expect(await screen.findByText("Presse · 3x8 · 40 kg")).toBeInTheDocument();
  expect(screen.getByText("Presse · 8 Wdh. · 40 kg")).toBeInTheDocument();
});

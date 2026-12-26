import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  expect(screen.queryByRole("heading", { name: legacyDate })).not.toBeInTheDocument();
  expect(within(day).getByText("Tagesplan anzeigen").closest("details")).not.toHaveAttribute("open");
  expect(within(day).getByText("Trainingseinträge anzeigen").closest("details")).not.toHaveAttribute("open");
  fireEvent.click(within(day).getByText("Tagesplan anzeigen"));
  fireEvent.click(within(day).getByText("Trainingseinträge anzeigen"));
  expect(within(day).getAllByRole("heading", { name: "strength" })).toHaveLength(3);
  expect(within(day).getByText(/Wdh. unbekannt/)).toBeInTheDocument();
  fireEvent.click(within(day).getByRole("button", { name: "Kraft öffnen, Einheit 1" }));
  expect(onStartEntry).toHaveBeenLastCalledWith(date, "gym", "a1");
  fireEvent.click(within(day).getByRole("button", { name: "Kraft öffnen, Einheit 3" }));
  expect(onStartEntry).toHaveBeenLastCalledWith(date, "gym", "p2");
  fireEvent.click(within(day).getByRole("button", { name: `Tagesplan für ${date} öffnen` }));
  expect(onOpenDailyPlan).toHaveBeenCalledWith(date);
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: /Dienstag, 3\. März/ }));
  const oldDay = screen.getByRole("heading", { name: legacyDate }).closest("section");
  fireEvent.click(within(oldDay).getByText("Tagesplan anzeigen"));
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
  expect(onStartEntry).toHaveBeenCalledWith(date, "gym", "a1");
});

it("does not display empty days when the week cannot be loaded", async () => {
  const getJson = vi.fn().mockRejectedValue(new Error("offline"));
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={vi.fn()} onOpenHistory={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  expect(screen.queryByText("Kein Tagesplan gespeichert.")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Woche erneut laden" })).toBeEnabled();
});

it("clears the selected day while another week loads and informs the dashboard", async () => {
  const getJson = vi.fn(async (path) => {
    const query = new URLSearchParams(path.split("?")[1]);
    if (query.get("from") === "2026-02-23") return new Promise(() => {});
    const kind = query.get("kind");
    return page(kind, kind === "plan" ? [plan] : [actual], 0, 1, null);
  });
  const onDateChange = vi.fn();
  render(<SessionWeek getJson={getJson} date={date} onDateChange={onDateChange}
    dashboard={({ loaded }) => <p>{loaded ? "Daten geladen" : "Daten noch nicht geladen"}</p>} />);
  await screen.findByRole("heading", { name: `${date} · Heute` });
  fireEvent.click(screen.getAllByRole("button", { name: "Vorige Woche" })[0]);
  expect(onDateChange).toHaveBeenCalledWith("2026-02-23");
  expect(screen.queryByRole("heading", { name: `${date} · Heute` })).not.toBeInTheDocument();
  expect(screen.getByText("Daten noch nicht geladen")).toBeVisible();
  expect(screen.queryByText("Kein Tagesplan gespeichert.")).not.toBeInTheDocument();
  expect(screen.getByText("Woche wird geladen …")).toBeVisible();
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
  fireEvent.click(within(day).getByRole("button", { name: "Kraft öffnen, Einheit 1" }));
  expect(onStartEntry).toHaveBeenCalledWith(date, "gym", "a1");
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
  await screen.findByRole("heading", { name: `${date} · Heute` });
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: /Dienstag, 3\. März/ }));
  const day = screen.getByRole("heading", { name: legacyDate }).closest("section");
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
  await screen.findByRole("heading", { name: `${date} · Heute` });
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: /Dienstag, 3\. März/ }));
  fireEvent.click(screen.getByText("Tagesplan anzeigen"));
  fireEvent.click(screen.getByText("Trainingseinträge anzeigen"));
  expect(screen.getByText("Presse · 3x8 · 40 kg")).toBeInTheDocument();
  expect(screen.getByText("Presse · 8 Wdh. · 40 kg")).toBeInTheDocument();
});

it("shows morning values for the selected versioned or legacy day and loads strength history only on request", async () => {
  const v2Actual = { ...actual, data: { ...actual.data, observations: { sleep_h: 7 } } };
  const oldActual = { ...legacyActual, data: { sleep_h: 6 } };
  const getJson = vi.fn(async (path) => {
    if (path === "/actuals?limit=120&offset=0") {
      throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      return page(kind, kind === "actual" ? [v2Actual, oldActual] : [], 0, kind === "actual" ? 2 : 0, null);
    }
    if (path === "/training/strength-progression/mappings") throw new Error("offline");
    return {};
  });
  render(<HomeDashboard getJson={getJson} date={date} onStartEntry={vi.fn()} />);
  await screen.findByRole("heading", { name: `${date} · Heute` });
  expect(within(screen.getByRole("heading", { name: "Morgenwerte" }).closest("section")).getByText("7 h")).toBeVisible();
  const history = screen.getByText("Kraftverlauf anzeigen").closest("details");
  expect(history).not.toHaveAttribute("open");
  expect(getJson).not.toHaveBeenCalledWith("/training/strength-progression/mappings");
  fireEvent.click(within(screen.getByRole("group", { name: "Woche" })).getByRole("button", { name: /Dienstag, 3\. März/ }));
  expect(within(screen.getByRole("heading", { name: "Morgenwerte" }).closest("section")).getByText("6 h")).toBeVisible();
  await waitFor(() => expect(getJson).toHaveBeenCalledWith("/checkin/status?date=2026-03-03"));
  fireEvent.click(screen.getByText("Kraftverlauf anzeigen"));
  expect(await screen.findByText(/Persönliche Übungszuordnungen nicht geladen/)).toBeVisible();
  expect(getJson).toHaveBeenCalledWith("/training/strength-progression/mappings");
});

it("reports ambiguous morning values instead of choosing one entry", async () => {
  const v2Actual = { ...actual, data: { ...actual.data, observations: { sleep_h: 7 } } };
  const oldActual = { ...legacyActual, date, data: { sleep_h: 6 } };
  const getJson = vi.fn(async (path) => {
    if (path === "/actuals?limit=120&offset=0") {
      throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      return page(kind, kind === "actual" ? [v2Actual, oldActual] : [], 0, kind === "actual" ? 2 : 0, null);
    }
    return {};
  });
  render(<HomeDashboard getJson={getJson} date={date} />);
  expect(await screen.findByText(/Morgenwerte nicht angezeigt/)).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Morgenwerte" })).not.toBeInTheDocument();
  expect(screen.getByText(/Für diesen Tag liegen mehrere Trainingseinträge vor; bitte/)).toBeVisible();
});

it("does not claim missing morning values when the selected week fails to load", async () => {
  const getJson = vi.fn(async (path) => {
    if (path === "/actuals?limit=120&offset=0") {
      throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
    }
    if (path.startsWith("/v2/sessions/timeline?")) throw new Error("offline");
    return {};
  });
  render(<HomeDashboard getJson={getJson} date={date} />);
  expect(await screen.findByText(/Woche konnte nicht geladen werden: offline/)).toBeVisible();
  expect(screen.queryByText("Für diesen Tag sind keine Morgenwerte erfasst.")).not.toBeInTheDocument();
});

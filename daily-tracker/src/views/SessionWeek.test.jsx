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
  render(<SessionWeek getJson={getJson} date={date} onOpenV2={onOpenV2} onOpenHistory={onOpenHistory} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  expect(within(day).getByText(/strength · ID p1/)).toBeInTheDocument();
  expect(within(day).getByText(/strength · ID p2/)).toBeInTheDocument();
  expect(within(day).getByText(/1 Sätze · ID a1/)).toBeInTheDocument();
  fireEvent.click(within(day).getByRole("button", { name: `Einheiten für ${date} öffnen` }));
  expect(onOpenV2).toHaveBeenCalledWith(date);
  const oldDay = screen.getByRole("heading", { name: legacyDate }).closest("section");
  expect(within(oldDay).getByText("Bisheriger Tagesplan vorhanden.")).toBeInTheDocument();
  fireEvent.click(within(oldDay).getByRole("button", { name: "Bisherige Einträge im Verlauf öffnen" }));
  expect(onOpenHistory).toHaveBeenCalledOnce();
  expect(getJson).toHaveBeenCalledWith(
    "/v2/sessions/timeline?kind=plan&from=2026-03-02&to=2026-03-08&limit=100&offset=1");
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
    return {};
  });
  const onOpenV2 = vi.fn();
  render(<HomeDashboard getJson={getJson} date={date} onOpenV2={onOpenV2} onOpenHistory={vi.fn()} />);
  const day = (await screen.findByRole("heading", { name: `${date} · Heute` })).closest("section");
  fireEvent.click(within(day).getByRole("button", { name: `Einheiten für ${date} öffnen` }));
  expect(onOpenV2).toHaveBeenCalledWith(date);
  expect(screen.getByText(/Analysen, Gewichts- und Ernährungsdaten sind hier noch nicht verfügbar/)).toBeInTheDocument();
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
  expect(within(day).getByText(/strength · ID p1/)).toBeInTheDocument();
});

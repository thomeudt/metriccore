import React, { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App.jsx";
import { todayIso } from "./helpers/todayIso.js";
import { newDayPlan } from "./helpers/dayPlanEditor.js";
import { addDaysIso, getWeekDates } from "./helpers/format.js";

const today = todayIso();
const plan = {
  version: "DAY_PLAN v1", date: today, ride: { planned: false },
  gym: { planned: true, session_type: "Lower B", targets: [{ exercise: "Beinpresse", sets: "3x12", load: "148.5kg", RIR: "2", tempo: "" }] },
};
const revision = "a".repeat(64);
let stored, writes, failWrites, conflictWrites, validationWrites, releasePost;

beforeEach(() => {
  stored = []; writes = []; failWrites = false; conflictWrites = false; validationWrites = false; releasePost = null;
  localStorage.setItem("repify_google_token", "t");
  localStorage.setItem("repify_google_user", JSON.stringify({ name: "Test", exp: Date.now() / 1000 + 7200 }));
  window.scrollTo = vi.fn();
  window.alert = vi.fn();
  window.confirm = vi.fn(() => true);
  vi.stubGlobal("fetch", vi.fn(async (url, { method = "GET", body, headers } = {}) => {
    const path = String(url).replace(/.*\/api/, "");
    const json = (data, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => data });
    if (method !== "GET") {
      const data = body ? JSON.parse(body) : undefined;
      writes.push([method, path, data, headers]);
      if (conflictWrites) return { ok: false, status: 409 };
      if (validationWrites) return {
        ok: false, status: 400, headers: { get: () => "application/json" },
        json: async () => ({ error: "Invalid value at gym.sets[].reps" }),
      };
      if (failWrites) return json({}, false);
      if (method === "PATCH" && /^\/actuals\/\d+\/sets$/.test(path)) {
        const entry = stored.find((item) => item.id === Number(path.split("/")[2]));
        const sets = [...(entry.data.gym?.sets ?? [])];
        for (const operation of data.operations) {
          if (operation.op === "insert") sets.splice(operation.index, 0, operation.set);
          else if (operation.op === "update") sets[operation.index] = { ...sets[operation.index], ...operation.changes };
          else sets.splice(operation.index, 1);
        }
        entry.data = { ...entry.data, gym: { ...entry.data.gym, sets } };
        return json({ data: entry.data, revision });
      }
      if (method === "POST") {
        await new Promise((resolve) => { releasePost = resolve; });
        stored.push({ id: 7, date: data.date, data });
        return json({ id: 7, revision });
      }
      stored = [{ id: 7, date: data.date, data }];
      return json({ message: "ok", revision });
    }
    if (path.startsWith("/actuals")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const limit = Math.min(Number(params.get("limit")) || 30, 100);
      const offset = Number(params.get("offset")) || 0;
      const filtered = stored.filter((item) =>
        (!params.get("from") || item.date >= params.get("from")) &&
        (!params.get("to") || item.date <= params.get("to")));
      const items = filtered.slice(offset, offset + limit).map((item) => ({ ...item, revision }));
      const end = offset + items.length;
      const hasMore = end < filtered.length;
      return json({
        items: structuredClone(items),
        actuals_write_version: 2,
        pagination: { limit, offset, total: filtered.length, hasMore, nextOffset: hasMore ? end : null },
      });
    }
    if (path.startsWith("/v2/sessions/week?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const from = params.get("from"), to = params.get("to");
      return json({ from, to, byDate: Object.fromEntries(getWeekDates(from).map((day) => [day, null])),
        plans: plan.date >= from && plan.date <= to
          ? [{ date: plan.date, source: "legacy", legacy_id: null, revision: 1, data: plan }] : [],
        actuals: stored.filter((item) => item.date >= from && item.date <= to)
          .map((item) => ({ date: item.date, source: "legacy", legacy_id: item.id, revision, data: item.data })) });
    }
    if (path.startsWith("/v2/sessions/timeline?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const limit = Number(params.get("limit")), offset = Number(params.get("offset"));
      const kind = params.get("kind");
      const all = kind === "actual" ? stored.map((item) => ({
        date: item.date, source: "legacy", legacy_id: item.id, revision, data: item.data,
      })) : [];
      const items = all.slice(offset, offset + limit);
      const hasMore = offset + items.length < all.length;
      return json({ kind, items, pagination: { offset, limit, total: all.length, hasMore,
        nextOffset: hasMore ? offset + items.length : null } });
    }
    if (path.startsWith("/daily-plans")) return json({ plan });
    if (path === "/session-policy") return json({ cutover_date: null, default_format: "v1" });
    if (path.startsWith("/weight")) return json({ points: [] });
    if (path === "/exercises") return json({ catalog: { exercises: [] }, personal: [] });
    return json({});
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

const tap = (name) => fireEvent.click(screen.getByRole("button", { name }));
it("zeigt vier Hauptnavigationseinträge ohne Coach", () => {
  render(<App />);
  const nav = screen.getByRole("navigation", { name: "Hauptnavigation" });
  expect(nav.querySelectorAll("button")).toHaveLength(4);
  expect(screen.queryByRole("button", { name: "Coach" })).not.toBeInTheDocument();
});

it("warnt beim Verlassen eines geänderten Tagesplans einschließlich Browser-Zurück", async () => {
  const fetchDefault = fetch.getMockImplementation();
  const fullPlan = newDayPlan(today, { training_day: { template: { session: "Upper A" } } });
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path.startsWith("/daily-plans?")) return Promise.resolve({
      ok: true, json: async () => ({ items: [fullPlan], revisions: { [today]: 3 } }),
    });
    if (path === `/daily-plans/${today}`) return Promise.resolve({
      ok: true, json: async () => ({ plan: fullPlan, revision: 3 }),
    });
    if (path.startsWith("/training/dashboard")) return Promise.resolve({
      ok: true, json: async () => ({ training_day: { template: { session: "Upper A" } } }),
    });
    if (path.startsWith("/v2/sessions/week?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const from = params.get("from"), to = params.get("to");
      return Promise.resolve({ ok: true, json: async () => ({ from, to,
        byDate: Object.fromEntries(getWeekDates(from).map((day) => [day, null])),
        plans: [{ date: today, source: "legacy", legacy_id: null, revision: 3, data: fullPlan }], actuals: [] }) });
    }
    return fetchDefault(url, options);
  });
  window.history.replaceState(null, "");
  window.confirm.mockReturnValue(false);
  render(<App />);
  fireEvent.click((await screen.findAllByRole("button", { name: "Plan bearbeiten" }))[0]);
  fireEvent.change(await screen.findByLabelText("Notiz zum Tag"), { target: { value: "Offen" } });
  fireEvent.click(screen.getByRole("button", { name: "Plan", exact: true }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("ungespeicherte"));
  expect(screen.getByLabelText("Notiz zum Tag")).toHaveValue("Offen");
  fireEvent.popState(window, { state: { view: "home", depth: 0 } });
  expect(screen.getByLabelText("Notiz zum Tag")).toHaveValue("Offen");
  expect(window.history.state.view).toBe("plan-editor");
  window.confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Plan", exact: true }));
  expect(await screen.findByRole("heading", { name: "Plan" })).toBeInTheDocument();
});

it("protects a v2 editor draft during navigation and browser back", async () => {
  const fetchDefault = fetch.getMockImplementation();
  const v2Plan = { version: "DAY_PLAN v2", date: today, status: "planned",
    sessions: [{ session_id: "p", sport: "strength", objective: "Kraft", exercises: [] }] };
  const v2Actual = { version: "DAILY_ACTUALS v2", date: today, sessions: [{
    session_id: "strength", sport: "strength", sets: [
      { set_id: "a", recorded_name: "Presse", exercise_id: "press", reps: 10 },
      { set_id: "b", recorded_name: "Beinpresse", reps: 10 },
    ],
  }] };
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    const ok = (body) => Promise.resolve({ ok: true, json: async () => body });
    if (path.startsWith("/actuals")) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "upgrade", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    if (path === `/daily-plans/${today}`) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "upgrade", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    if (path.startsWith("/v2/sessions/timeline?")) {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      const data = kind === "plan" ? v2Plan : v2Actual;
      const items = [{ date: today, source: "v2", legacy_id: null, revision: 1, data }];
      if (kind === "actual") items.unshift({ date: addDaysIso(today, -1), source: "legacy", legacy_id: 7, revision,
        data: { gym: { done: true, sets: [{ exercise: "Beinpresse", reps: 10 }] } } });
      return ok({ kind, items,
        pagination: { offset: 0, limit: 100, total: items.length, hasMore: false, nextOffset: null } });
    }
    if (path === `/v2/sessions/plans/${today}`) return ok({ day: v2Plan, revision: 1 });
    if (path === `/v2/sessions/actuals/${today}`) return ok({ day: v2Actual, revision: 1 });
    if (path.startsWith("/v2/sessions/week?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const from = params.get("from"), to = params.get("to");
      return ok({ from, to, byDate: Object.fromEntries(getWeekDates(from).map((day) => [day, null])),
        plans: [{ date: today, source: "v2", legacy_id: null, revision: 1, data: v2Plan }],
        actuals: [{ date: today, source: "v2", legacy_id: null, revision: 1, data: v2Actual }] });
    }
    if (path === "/exercises") return ok({ catalog: { exercises: [
      { id: "press", primary_muscles: ["quadriceps"], variants: [] },
    ] }, personal: [] });
    return fetchDefault(url, options);
  });
  window.history.replaceState(null, "");
  window.confirm.mockReturnValue(false);
  render(<App />);
  expect(await screen.findByTitle("Näherungsweise 2 in 14 Tagen")).toHaveTextContent("~2");
  expect(screen.getByText("1 Satz ohne Zuordnung nicht mitgezählt.")).toBeInTheDocument();
  fireEvent.click((await screen.findAllByRole("button", { name: "Plan bearbeiten" }))[0]);
  fireEvent.change(await screen.findByLabelText("Ziel, Einheit 1"), { target: { value: "Entwurf" } });
  fireEvent.click(screen.getByRole("button", { name: "Plan", exact: true }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("ungespeicherte"));
  expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Entwurf");
  fireEvent.popState(window, { state: { view: "home", depth: 0 } });
  expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Entwurf");
  expect(window.history.state.view).toBe("sessions-v2");
});

it("opens existing legacy actuals even when the same day has a v2 plan", async () => {
  stored = [{ id: 7, date: today, data: { date: today, sleep_h: 8 } }];
  const fetchDefault = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path === `/daily-plans/${today}`) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "upgrade", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    return fetchDefault(url, options);
  });
  render(<App />);
  tap("Erfassen");
  expect(await screen.findByDisplayValue("8")).toBeInTheDocument();
  expect(window.alert).toHaveBeenCalledWith(expect.stringContaining("ohne Übernahme"));
  expect(writes).toHaveLength(0);
});

it("uses the server cutover for a new v2 actual alongside an existing v1 plan", async () => {
  const fetchDefault = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path === "/session-policy") return Promise.resolve({
      ok: true, json: async () => ({ cutover_date: today, default_format: "v1" }),
    });
    if (path === `/v2/sessions/actuals/${today}`) return Promise.resolve({
      ok: true, json: async () => ({ day: null, revision: 0 }),
    });
    if (path === `/v2/sessions/plans/${today}`) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "Legacy plan exists", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    return fetchDefault(url, options);
  });
  render(<App />);
  tap("Erfassen");
  expect(await screen.findByLabelText("Schlaf (h)")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it("opens a v2 day without a cutover on a new installation", async () => {
  const fetchDefault = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path === "/session-policy") return Promise.resolve({
      ok: true, json: async () => ({ cutover_date: null, default_format: "v2" }),
    });
    if (path.startsWith(`/v2/sessions/plans/${today}`) ||
        path.startsWith(`/v2/sessions/actuals/${today}`)) return Promise.resolve({
      ok: true, json: async () => ({ day: null, revision: 0 }),
    });
    if (path === `/daily-plans/${today}`) return Promise.resolve({
      ok: true, json: async () => ({ plan: null, revision: 0 }),
    });
    return fetchDefault(url, options);
  });
  render(<App />);
  tap("Erfassen");
  expect(await screen.findByLabelText("Schlaf (h)")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it("opens the v2 day from the normal recording navigation", async () => {
  const fetchDefault = fetch.getMockImplementation();
  const v2Plan = { version: "DAY_PLAN v2", date: today, status: "planned", sessions: [] };
  const v2Actual = { version: "DAILY_ACTUALS v2", date: today, sessions: [
    { session_id: "one", sport: "strength", sets: [] },
  ] };
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path.startsWith("/actuals")) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "upgrade", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    if (path === `/v2/sessions/plans/${today}`) return Promise.resolve({ ok: true, json: async () => ({ day: v2Plan, revision: 1 }) });
    if (path === `/v2/sessions/actuals/${today}`) return Promise.resolve({ ok: true, json: async () => ({ day: v2Actual, revision: 1 }) });
    return fetchDefault(url, options);
  });
  window.history.replaceState(null, "");
  window.confirm.mockReturnValue(false);
  render(<App />);
  tap("Erfassen");
  fireEvent.change(await screen.findByLabelText("Schlaf (h)"), { target: { value: "7" } });
  fireEvent.click(await screen.findByRole("button", { name: "Gym" }));
  expect(await screen.findByText(/Für diesen Tag sind keine Übungen geplant/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Plan", exact: true }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("ungespeicherte"));
  fireEvent.click(screen.getByRole("button", { name: "Morgen" }));
  expect(screen.getByLabelText("Schlaf (h)")).toHaveValue(7);
  fireEvent.popState(window, { state: { view: "home", depth: 0 } });
  expect(screen.getByLabelText("Schlaf (h)")).toHaveValue(7);
  expect(window.history.state.view).toBe("form");
  fireEvent.click(screen.getByRole("button", { name: "Check-in mit Maßen und Fotos öffnen" }));
  expect(screen.getByLabelText("Schlaf (h)")).toHaveValue(7);
  expect(window.alert).not.toHaveBeenCalled();
});

it("discards persisted v2 drafts only after confirmed navigation", async () => {
  localStorage.setItem("repify_google_user", JSON.stringify({ userId: "test-user", name: "Test", exp: Date.now() / 1000 + 7200 }));
  sessionStorage.clear();
  const fetchDefault = fetch.getMockImplementation();
  const v2Plan = { version: "DAY_PLAN v2", date: today, sessions: [] };
  const v2Actual = { version: "DAILY_ACTUALS v2", date: today, sessions: [{
    session_id: "one", sport: "strength", sets: [{ set_id: "s", recorded_name: "Presse" }],
  }] };
  fetch.mockImplementation((url, options) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path.startsWith("/actuals")) return Promise.resolve({
      ok: false, status: 409, headers: { get: () => "application/json" },
      json: async () => ({ error: "upgrade", code: "SESSION_V2_UPGRADE_REQUIRED" }),
    });
    if (path === `/v2/sessions/plans/${today}`) return Promise.resolve({ ok: true, json: async () => ({ day: v2Plan, revision: 1 }) });
    if (path === `/v2/sessions/actuals/${today}`) return Promise.resolve({ ok: true, json: async () => ({ day: v2Actual, revision: 1 }) });
    return fetchDefault(url, options);
  });
  window.history.replaceState(null, "");
  render(<App />);
  tap("Erfassen");
  fireEvent.change(await screen.findByLabelText("Schlaf (h)"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Gym" }));
  fireEvent.change(await screen.findByLabelText("Gewicht"), { target: { value: "45" } });
  const dayKey = `metriccore:v2-draft:test-user:${today}:day`;
  const setKey = `metriccore:v2-draft:test-user:${today}:session:one`;
  const otherKey = `metriccore:v2-draft:other:${today}:day`;
  sessionStorage.setItem(otherKey, "other");
  expect(sessionStorage.getItem(dayKey)).not.toBeNull();
  expect(sessionStorage.getItem(setKey)).not.toBeNull();
  window.confirm.mockReturnValue(false);
  tap("Plan");
  expect(sessionStorage.getItem(setKey)).not.toBeNull();
  window.confirm.mockReturnValue(true);
  const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("storage"); });
  tap("Plan");
  expect(window.alert).toHaveBeenCalledWith(expect.stringContaining("nicht vollständig verworfen"));
  expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
  remove.mockRestore();
  tap("Plan");
  expect(sessionStorage.getItem(dayKey)).toBeNull();
  expect(sessionStorage.getItem(setKey)).toBeNull();
  expect(sessionStorage.getItem(otherKey)).toBe("other");
  sessionStorage.clear();
});

async function openGym() {
  render(<StrictMode><App /></StrictMode>);
  tap("Erfassen");
  fireEvent.click(await screen.findByRole("button", { name: "Gym" }));
}

it("speichert schnelle Saetze nacheinander in genau einen Eintrag", async () => {
  await openGym();
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => new URL(url, window.location.origin).pathname === "/api/exercises")).toBe(true));
  tap("Satz fertig");
  tap("Satz fertig");
  await waitFor(() => expect(releasePost).toBeTruthy());
  expect(writes.map(([m]) => m)).toEqual(["POST"]);
  await act(async () => releasePost());
  await screen.findByText("Gespeichert");
  await waitFor(() => expect(writes.at(-1)[2].gym.sets.filter((s) => s.reps === 12)).toHaveLength(2));
  expect(writes.filter(([m]) => m === "POST")).toHaveLength(1);
  expect(stored).toHaveLength(1);
  expect(stored[0].data.gym.done).toBe(true);

  // Wieder oeffnen setzt beim naechsten offenen Satz fort
  tap("Verlauf");
  tap("Erfassen");
  expect(await screen.findByText("2 von 3 Sätzen")).toBeInTheDocument();
});

it("zeigt einen Fehler, behaelt den Satz und speichert auf Wunsch erneut", async () => {
  failWrites = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openGym();
  tap("Satz fertig");
  expect(await screen.findByText(/Speichern nicht vollständig abgeschlossen/)).toBeInTheDocument();
  expect(screen.getByText("1 von 3 Sätzen")).toBeInTheDocument();
  failWrites = false;
  tap("Erneut speichern");
  await waitFor(() => expect(releasePost).toBeTruthy());
  await act(async () => releasePost());
  expect(await screen.findByText("Gespeichert")).toBeInTheDocument();
  expect(stored).toHaveLength(1);
});

it("zeigt das ungültige Feld und bewahrt den Entwurf bis zur Korrektur", async () => {
  validationWrites = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openGym();
  tap("Satz fertig");
  expect(await screen.findByText(/Ungültiger Wert im Feld gym\.sets\[\]\.reps/)).toBeInTheDocument();
  expect(screen.getByText("1 von 3 Sätzen")).toBeInTheDocument();
  validationWrites = false;
  tap("Erneut speichern");
  await waitFor(() => expect(releasePost).toBeTruthy());
  await act(async () => releasePost());
  expect(await screen.findByText("Gespeichert")).toBeInTheDocument();
  expect(screen.queryByText(/Ungültiger Wert im Feld/)).not.toBeInTheDocument();
});

it("behaelt Eingaben bei einem Versionskonflikt und schreibt nicht erneut", async () => {
  stored = [{ id: 7, date: today, data: { date: today } }];
  conflictWrites = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openGym();
  tap("Satz fertig");
  expect(await screen.findByText(/zwischenzeitlich geändert/)).toBeInTheDocument();
  expect(screen.getByText("1 von 3 Sätzen")).toBeInTheDocument();
  expect(writes).toHaveLength(1);
  expect(writes[0][3]["If-Match"]).toBe(`"${revision}"`);
  expect(screen.queryByRole("button", { name: "Erneut speichern" })).not.toBeInTheDocument();
});

it("stoppt automatisches Oeffnen bei mehreren Eintraegen desselben Tages", async () => {
  stored = [
    { id: 7, date: today, data: { date: today } },
    { id: 8, date: today, data: { date: today } },
  ];
  render(<App />);
  tap("Erfassen");
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(
    expect.stringContaining("mehrere Einträge"),
  ));
  expect(writes).toHaveLength(0);
});

it("verhindert neue Eintraege gegen ein Backend ohne sichere Schreibunterstuetzung", async () => {
  const normalFetch = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => {
    if (String(url).includes("/actuals?from=")) {
      return Promise.resolve({
        ok: true, json: async () => ({ items: [], pagination: { total: 0 } }),
      });
    }
    return normalFetch(url, options);
  });
  render(<App />);
  tap("Erfassen");
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(
    expect.stringContaining("Backend unterstützt noch keine sichere Speicherung"),
  ));
  expect(writes).toHaveLength(0);
});

it("loescht einen zwischenzeitlich geaenderten Verlaufseintrag nicht", async () => {
  stored = [{ id: 7, date: today, data: { date: today, sleep_h: 8 } }];
  conflictWrites = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<App />);
  tap("Verlauf");
  fireEvent.click(await screen.findByText("Morgenwerte"));
  tap("Löschen");
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(
    expect.stringContaining("nicht gelöscht"),
  ));
  expect(writes[0][0]).toBe("DELETE");
  expect(writes[0][3]["If-Match"]).toBe(`"${revision}"`);
  expect(stored).toHaveLength(1);
});

it("bietet geplante Uebungen auch an, wenn morgens schon ohne Plan gespeichert wurde", async () => {
  stored = [{ id: 7, date: today, data: { date: today, sleep_h: 8, gym: { done: false, session_type: "", sets: [] } } }];
  await openGym();
  expect(screen.getByRole("heading", { name: "Beinpresse" })).toBeInTheDocument();
  tap("Satz fertig");
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[0][0]).toBe("PATCH");
  expect(writes[0][3]["If-Match"]).toBe(`"${revision}"`);
  expect(writes[1][0]).toBe("PUT");
  expect(writes[1][2]).toMatchObject({ sleep_h: 8, gym: { session_type: "Lower B" } });
});

it("speichert Satzänderungen gezielt und erhält unbekannte Satzdetails", async () => {
  stored = [{ id: 7, date: today, data: { date: today, gym: {
    done: false, session_type: "Lower B",
    sets: [{ exercise: "Beinpresse", reps: "", load: "", RIR: "", custom: { original: true } }],
  } } }];
  await openGym();
  tap("Satz fertig");
  await waitFor(() => expect(writes.some(([method]) => method === "PATCH")).toBe(true));
  expect(writes[0][2].operations).toEqual([
    expect.objectContaining({ op: "update", index: 0, changes: expect.objectContaining({ reps: expect.any(Number) }) }),
  ]);
  expect(stored[0].data.gym.sets[0].custom).toEqual({ original: true });
});

it("meldet einen Teilfehler, wenn nach gespeicherten Sätzen der restliche Tag kollidiert", async () => {
  stored = [{ id: 7, date: today, data: { date: today, gym: {
    done: false, session_type: "Lower B",
    sets: [{ exercise: "Beinpresse", reps: "", load: "", RIR: "", custom: "keep" }],
  } } }];
  const defaultFetch = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => options?.method === "PUT" && String(url).endsWith("/actuals/7")
    ? Promise.resolve({ ok: false, status: 409 }) : defaultFetch(url, options));
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openGym();
  tap("Satz fertig");
  expect(await screen.findByRole("alert")).toHaveTextContent("Satzänderungen wurden bereits gespeichert");
  expect(stored[0].data.gym.sets[0]).toMatchObject({ reps: expect.any(Number), custom: "keep" });
});

it("wiederholt Satzoperationen nach einer verlorenen Antwort nicht automatisch", async () => {
  stored = [{ id: 7, date: today, data: { date: today, gym: {
    done: false, session_type: "Lower B",
    sets: [
      { exercise: "Beinpresse", reps: "", load: "", RIR: "" },
      { exercise: "Beinpresse", reps: "", load: "", RIR: "" },
    ],
  } } }];
  const defaultFetch = fetch.getMockImplementation();
  fetch.mockImplementation(async (url, options) => {
    const response = await defaultFetch(url, options);
    if (options?.method === "PATCH" && String(url).endsWith("/actuals/7/sets")) {
      throw new TypeError("Network response lost");
    }
    return response;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openGym();
  tap("Satz fertig");
  expect(await screen.findByRole("alert")).toHaveTextContent("Speicherstand der Satzänderungen ist unklar");
  expect(screen.queryByRole("button", { name: "Erneut speichern" })).not.toBeInTheDocument();
  act(() => window.dispatchEvent(new Event("online")));
  tap("Satz fertig");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1400)));
  expect(writes.filter(([method]) => method === "PATCH")).toHaveLength(1);
});

it("speichert weitere Satzänderungen nach einem laufenden Satz-PATCH", async () => {
  stored = [{ id: 7, date: today, data: { date: today, gym: {
    done: false, session_type: "Lower B",
    sets: [
      { exercise: "Beinpresse", reps: "", load: "", RIR: "", custom: "first" },
      { exercise: "Beinpresse", reps: "", load: "", RIR: "", custom: "second" },
    ],
  } } }];
  const defaultFetch = fetch.getMockImplementation();
  let releasePatch;
  fetch.mockImplementation(async (url, options) => {
    if (options?.method === "PATCH" && !releasePatch) {
      await new Promise((resolve) => { releasePatch = resolve; });
    }
    return defaultFetch(url, options);
  });
  await openGym();
  tap("Satz fertig");
  await waitFor(() => expect(releasePatch).toBeTruthy());
  tap("Satz fertig");
  await act(async () => releasePatch());
  await waitFor(() => expect(stored[0].data.gym.sets.every((set) => typeof set.reps === "number")).toBe(true));
  expect(writes.filter(([method]) => method === "PATCH")).toHaveLength(2);
  expect(stored[0].data.gym.sets.map((set) => set.custom)).toEqual(["first", "second"]);
});

function openBackupExport() {
  const createObjectURL = vi.fn(() => "blob:backup");
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL,
    revokeObjectURL: vi.fn(),
  }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  tap("Alle Einträge herunterladen");
  return createObjectURL;
}

it("exportiert alle 205 Einträge über drei API-Seiten in ein Backup", async () => {
  stored = Array.from({ length: 205 }, (_, i) => ({ id: i + 1, date: today, data: { date: today } }));
  const createObjectURL = openBackupExport();

  await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
  const offsets = fetch.mock.calls
    .map(([url]) => String(url).match(/\/actuals\?limit=100&offset=(\d+)$/)?.[1])
    .filter((offset) => offset !== undefined);
  expect(offsets).toEqual(["0", "100", "200"]);

  const backup = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(JSON.parse(reader.result));
    reader.onerror = reject;
    reader.readAsText(createObjectURL.mock.calls[0][0]);
  });
  expect(backup.items).toEqual(stored.map((item) => ({ ...item, revision })));
  expect(backup.pagination).toMatchObject({ total: 205, hasMore: false, nextOffset: null });
});

it("erstellt bei einem Fehler auf einer Folgeseite kein Teilbackup", async () => {
  stored = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, date: today, data: { date: today } }));
  const fetchPage = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => {
    if (String(url).endsWith("/actuals?limit=100&offset=100")) {
      return Promise.resolve({ ok: false, status: 500 });
    }
    return fetchPage(url, options);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const createObjectURL = openBackupExport();

  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(
    "Das Backup konnte nicht vollständig geladen werden. Bitte versuche es erneut.",
  ));
  expect(createObjectURL).not.toHaveBeenCalled();
});

it("holt vor dem Import eine Vorschau und sendet deren Revisionen erst nach Bestätigung", async () => {
  const defaultFetch = fetch.getMockImplementation();
  const calls = [];
  const expected = [{ id: 7, date: today, revision }];
  fetch.mockImplementation((url, options) => {
    if (String(url).endsWith("/actuals/import")) {
      const body = JSON.parse(options.body);
      calls.push(body);
      return Promise.resolve({ ok: true, json: async () => body.preview
        ? { expected } : { message: "ok", inserted: 0, updated: 1 } });
    }
    return defaultFetch(url, options);
  });
  const { container } = render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  fireEvent.change(container.querySelector('input[type="file"]'), { target: {
    files: [new File([JSON.stringify([{ date: today, notes: "Backup" }])], "backup.json", { type: "application/json" })],
  } });
  const button = screen.getByRole("button", { name: "Import starten" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[0]).toMatchObject({ preview: true, mode: "merge" });
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("1 vorhandene Einträge"));
  expect(calls[1]).toMatchObject({ expected, mode: "merge" });
});

it("verwirft ein Backup mit ungültigen Einträgen vollständig", async () => {
  const { container } = render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  fireEvent.change(container.querySelector('input[type="file"]'), { target: {
    files: [new File([JSON.stringify([{ date: today }, { notes: "ohne Datum" }])], "backup.json", { type: "application/json" })],
  } });
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining("Ungültige Backup-Datei")));
  expect(screen.getByRole("button", { name: "Import starten" })).toBeDisabled();
});

it("ignoriert das verspätete Leseergebnis einer zuvor gewählten Datei", async () => {
  const readers = [];
  vi.stubGlobal("FileReader", class {
    readAsText() { readers.push(this); }
  });
  const { container } = render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  const input = container.querySelector('input[type="file"]');
  fireEvent.change(input, { target: { files: [new File([""], "alt.json")] } });
  fireEvent.change(input, { target: { files: [new File([""], "neu.json")] } });
  await act(async () => {
    readers[1].result = JSON.stringify([{ date: today }]);
    readers[1].onload();
    readers[0].result = "invalid";
    readers[0].onload();
  });
  expect(screen.getByText("1 Einträge erkannt")).toBeInTheDocument();
  expect(window.alert).not.toHaveBeenCalled();
});

it("exports validated mixed session data without calling it a backup", async () => {
  vi.stubEnv("VITE_SESSION_V2_EXPERIMENTAL", "true");
  const fetchDefault = fetch.getMockImplementation();
  const exported = {
    version: "SESSION_DATA_EXPORT v1", exported_at: "2026-03-10T12:00:00Z",
    limitations: ["Not a restorable backup."], plans: [],
    actuals: [{ date: today, source: "v2", legacy_id: null, revision: 1,
      data: { version: "DAILY_ACTUALS v2", date: today, sessions: [] } }],
  };
  fetch.mockImplementation((url, options) => String(url).endsWith("/v2/sessions/export")
    ? Promise.resolve({ ok: true, json: async () => exported }) : fetchDefault(url, options));
  const createObjectURL = vi.fn(() => "blob:export");
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  expect(screen.getByText(/Er ist kein Backup/)).toBeInTheDocument();
  tap("Sitzungsdaten exportieren");
  await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(JSON.parse(reader.result));
    reader.onerror = reject;
    reader.readAsText(createObjectURL.mock.calls[0][0]);
  });
  expect(data).toEqual(exported);
});

it("opens the experimental editor from the app and saves a synthetic session", async () => {
  vi.stubEnv("VITE_SESSION_V2_EXPERIMENTAL", "true");
  const fetchDefault = fetch.getMockImplementation();
  const syntheticWrites = [];
  fetch.mockImplementation((url, options = {}) => {
    const path = String(url).replace(/.*\/api/, "");
    if (path.startsWith("/v2/sessions/week?") || path.startsWith("/v2/sessions/timeline?")) {
      return fetchDefault(url, options);
    }
    if (!path.startsWith("/v2/sessions/")) return fetchDefault(url, options);
    if ((options.method ?? "GET") === "GET") {
      return Promise.resolve({ ok: true, json: async () => ({ day: null, revision: 0 }) });
    }
    const day = JSON.parse(options.body);
    syntheticWrites.push({ path, day, headers: options.headers });
    return Promise.resolve({ ok: true, json: async () => ({ day, revision: 1 }) });
  });
  render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  fireEvent.change(screen.getByLabelText("Datum für Sitzungstest"), { target: { value: "2026-03-10" } });
  tap("Experimentellen Sitzungseditor öffnen");
  const planSection = (await screen.findByRole("heading", { name: "Training", level: 2 })).closest("section");
  fireEvent.click(await within(planSection).findByRole("button", { name: "Rad" }));
  expect(within(planSection).queryByText("Keine Einheiten.")).not.toBeInTheDocument();
  fireEvent.click(within(planSection).getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(syntheticWrites).toHaveLength(1));
  expect(syntheticWrites[0]).toMatchObject({
    path: "/v2/sessions/plans/2026-03-10",
    day: { date: "2026-03-10", sessions: [{ sport: "cycling" }] },
    headers: { "If-Match": "0" },
  });
});

it("does not download an incomplete session export", async () => {
  vi.stubEnv("VITE_SESSION_V2_EXPERIMENTAL", "true");
  const fetchDefault = fetch.getMockImplementation();
  fetch.mockImplementation((url, options) => String(url).endsWith("/v2/sessions/export")
    ? Promise.resolve({ ok: true, json: async () => ({ version: "SESSION_DATA_EXPORT v1" }) })
    : fetchDefault(url, options));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const createObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }));
  render(<App />);
  tap("Konto und Daten");
  tap("Daten und Import");
  tap("Sitzungsdaten exportieren");
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(
    "Sitzungsdaten konnten nicht vollständig exportiert werden.",
  ));
  expect(createObjectURL).not.toHaveBeenCalled();
});

it("speichert Eingaben von selbst und bleibt mit der Zurueck-Geste in der App", async () => {
  window.history.replaceState(null, "");
  stored = [{ id: 7, date: today, data: { date: today, sleep_h: 8 } }];
  render(<StrictMode><App /></StrictMode>);
  tap("Verlauf");
  await screen.findByRole("heading", { name: "Verlauf" });
  tap("Erfassen");
  fireEvent.click(await screen.findByRole("button", { name: "müde" }));
  expect(writes).toHaveLength(0);
  await screen.findByText("Gespeichert", {}, { timeout: 3000 });
  expect(writes.map(([method]) => method)).toEqual(["PATCH", "PUT"]);
  expect(stored[0].data).toMatchObject({ sleep_h: 8, morning_check: { energy: "müde" } });

  act(() => window.history.back());
  expect(await screen.findByRole("heading", { name: "Verlauf" })).toBeInTheDocument();
});

it("sichert offene Eingaben beim Schliessen und legt fuer unberuehrte Tage nichts an", async () => {
  window.history.replaceState(null, "");
  render(<App />);
  const isHome = () => expect(screen.getByRole("button", { name: "Heute" })).toHaveAttribute("aria-current", "page");
  tap("Erfassen");
  fireEvent.click(await screen.findByRole("button", { name: "Schließen" }));
  await waitFor(isHome);
  expect(writes).toHaveLength(0);

  tap("Erfassen");
  fireEvent.click(await screen.findByRole("button", { name: "fit" }));
  tap("Schließen");
  await waitFor(() => expect(releasePost).toBeTruthy());
  await act(async () => releasePost());
  await waitFor(isHome);
  expect(writes.map(([m]) => m)).toEqual(["POST"]);
});

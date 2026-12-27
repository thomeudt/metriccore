import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import StrengthProgression from "./StrengthProgression.jsx";

it("loads mixed history and displays the provenance and incomplete warning", async () => {
  const items = [
    { source: "v2", date: "2025-01-02", legacy_id: null, revision: 1,
      data: { version: "DAILY_ACTUALS v2", date: "2025-01-02", sessions: [
        { session_id: "gym", sport: "strength", sets: [{ set_id: "one", recorded_name: "Row", reps: 9,
          load: { value: 42, unit: "kg", convention: "total" } }] },
        { session_id: "other", sport: "unknown", sets: [] },
      ] } },
    { source: "legacy", date: "2025-01-01", legacy_id: 1, revision: "r1",
      data: { gym: { done: true, sets: [{ exercise: "Row", reps: 8, load: 40 }] } } },
  ];
  const pages = vi.fn()
    .mockResolvedValueOnce({ kind: "actual", items: [items[0]],
      pagination: { offset: 0, limit: 100, total: 2, hasMore: true, nextOffset: 1 } })
    .mockResolvedValueOnce({ kind: "actual", items: [items[1]],
      pagination: { offset: 1, limit: 100, total: 2, hasMore: false, nextOffset: null } });
  const getJson = vi.fn((path) => path === "/exercises" ? Promise.resolve({ personal: [] }) :
    path === "/training/strength-progression/mappings" ? Promise.resolve({ available: true, mappings: [], omitted: 0 }) : pages());
  render(<StrengthProgression getJson={getJson} date="2025-01-02" />);
  fireEvent.click(await screen.findByText("Row"));
  expect(screen.getByText(/1\. Januar 2025 · 8 Wdh. · 40 kg/)).toBeInTheDocument();
  expect(screen.getByText(/2\. Januar 2025 · 9 Wdh. · 42 kg · total/)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/2025-01-0[12]|\bv[12]\b|\bgym\b|unbekannt/);
  expect(screen.getByText(/1 nicht klassifizierte Einheiten/)).toBeInTheDocument();
  expect(getJson).toHaveBeenCalledWith("/v2/sessions/timeline?kind=actual&to=2025-01-02&limit=100&offset=0");
  expect(getJson).toHaveBeenCalledWith("/v2/sessions/timeline?kind=actual&to=2025-01-02&limit=100&offset=1");
});

it("reports timeline failures instead of showing an empty history", async () => {
  render(<StrengthProgression getJson={vi.fn().mockRejectedValue(new Error("offline"))} date="2025-01-02" />);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
});

it("shows differently named v1 and v2 sets together only with a confirmed occurrence mapping", async () => {
  const personal = { id: "p1", exercise_id: "row", variant_id: null };
  const items = [
    { source: "legacy", date: "2025-01-01", legacy_id: 7, revision: "r1",
      data: { gym: { done: true, sets: [{ exercise: "Old row", reps: 8, load: 40 }] } } },
    { source: "v2", date: "2025-01-02", legacy_id: null, revision: 1,
      data: { version: "DAILY_ACTUALS v2", date: "2025-01-02", sessions: [{
        session_id: "gym", sport: "strength", sets: [{ set_id: "s", recorded_name: "New row",
          personal_exercise_id: "p1", exercise_id: "row", reps: 9, load: { value: 42, unit: "kg" } }],
      }] } },
  ];
  const getJson = vi.fn((path) => {
    if (path === "/exercises") return Promise.resolve({ personal: [personal] });
    if (path === "/training/strength-progression/mappings") return Promise.resolve({ available: true, omitted: 1, mappings: [{
      legacy_id: "7", revision: "r1", location: "/gym/sets/0/exercise",
      personal_exercise_id: "p1", exercise_id: "row", variant_id: null,
    }] });
    return Promise.resolve({ kind: "actual", items,
      pagination: { offset: 0, limit: 100, total: 2, hasMore: false, nextOffset: null } });
  });
  render(<StrengthProgression getJson={getJson} date="2025-01-02" />);
  fireEvent.click(await screen.findByText("New row / Old row"));
  expect(screen.getByText(/1\. Januar 2025 · Old row · 8 Wdh./)).toBeInTheDocument();
  expect(screen.getByText(/2\. Januar 2025 · New row · 9 Wdh./)).toBeInTheDocument();
  expect(screen.getByText(/1 veraltete oder nicht unterstützte/)).toBeInTheDocument();
});

it("keeps history visible and reports unavailable identity data", async () => {
  const getJson = vi.fn((path) => path === "/exercises" ? Promise.reject(new Error("offline")) :
    path === "/training/strength-progression/mappings" ? Promise.resolve({ available: true, mappings: [], omitted: 0 }) :
      Promise.resolve({ kind: "actual", items: [],
      pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null } }));
  render(<StrengthProgression getJson={getJson} date="2025-01-02" />);
  expect(await screen.findByText(/Persönliche Übungszuordnungen nicht geladen/)).toBeInTheDocument();
  expect(screen.getByText("Keine zugeordneten Sätze vorhanden.")).toBeInTheDocument();
});

it("shows conflicting same-name identities separately with a clear warning", async () => {
  const items = [
    { source: "legacy", date: "2025-01-01", legacy_id: 1, revision: "r1",
      data: { gym: { done: true, sets: [{ exercise: "Row", exercise_id: "one", reps: 8, load: 40 }] } } },
    { source: "v2", date: "2025-01-02", legacy_id: null, revision: 1,
      data: { version: "DAILY_ACTUALS v2", date: "2025-01-02", sessions: [{
        session_id: "gym", sport: "strength", sets: [{ set_id: "s", recorded_name: "Row",
          exercise_id: "two", reps: 9, load: { value: 42, unit: "kg" } }],
      }] } },
  ];
  const getJson = vi.fn((path) => {
    if (path === "/exercises") return Promise.resolve({ personal: [] });
    if (path === "/training/strength-progression/mappings") return Promise.resolve({ available: true, omitted: 0, mappings: [] });
    return Promise.resolve({ kind: "actual", items,
      pagination: { offset: 0, limit: 100, total: 2, hasMore: false, nextOffset: null } });
  });
  render(<StrengthProgression getJson={getJson} date="2025-01-02" />);
  const first = await screen.findByText("Row · Getrennt 1");
  fireEvent.click(first);
  fireEvent.click(screen.getByText("Row · Getrennt 2"));
  expect(screen.getByText(/1 Namen mit widersprüchlicher Zuordnung \(getrennt angezeigt\)/)).toBeInTheDocument();
  expect(screen.getByText(/1\. Januar 2025 · 8 Wdh. · 40 kg/)).toBeInTheDocument();
  expect(screen.getByText(/2\. Januar 2025 · 9 Wdh. · 42 kg/)).toBeInTheDocument();
});

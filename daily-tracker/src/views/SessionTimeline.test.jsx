import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AppViewRouter from "./AppViewRouter.jsx";
import SessionTimeline from "./SessionTimeline.jsx";

const v2 = {
  date: "2026-12-25", source: "v2", legacy_id: null, revision: 3,
  data: { version: "DAILY_ACTUALS v2", date: "2026-12-25", sessions: [
    { session_id: "one", sport: "strength", sets: [{ set_id: "a" }] },
    { session_id: "two", sport: "strength", sets: [] },
  ] },
};
const legacy = {
  date: "2026-12-24", source: "legacy", legacy_id: 7, revision: "a".repeat(64),
  data: { date: "2026-12-24", gym: { done: true, session_type: "Gym", sets: [] } },
};
const page = (items, offset, total, nextOffset) => ({
  kind: "actual", items,
  pagination: { offset, limit: 20, total, nextOffset, hasMore: nextOffset !== null },
});

describe("mixed session timeline", () => {
  it("shows multiple v2 sessions and legacy days without projecting either format", async () => {
    const getJson = vi.fn().mockResolvedValueOnce(page([v2], 0, 2, 1))
      .mockResolvedValueOnce(page([legacy], 1, 2, null));
    const onOpenV2 = vi.fn();
    const onEditLegacy = vi.fn();
    render(<SessionTimeline getJson={getJson} onOpenV2={onOpenV2}
      onEditLegacy={onEditLegacy} onDeleteLegacy={vi.fn()} />);
    expect(await screen.findAllByRole("heading", { name: "strength" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Kraft bearbeiten, Einheit 1" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(v2.date, "gym", "one");
    fireEvent.click(screen.getByRole("button", { name: "Kraft bearbeiten, Einheit 2" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(v2.date, "gym", "two");
    fireEvent.click(screen.getByRole("button", { name: "Ältere Tage laden" }));
    const legacySection = (await screen.findByRole("heading", { name: /bisheriger Eintrag/ })).closest("section");
    fireEvent.click(within(legacySection).getByText("Gym"));
    fireEvent.click(within(legacySection).getByRole("button", { name: "Bearbeiten" }));
    expect(onEditLegacy).toHaveBeenCalledWith({
      id: 7, date: legacy.date, data: legacy.data, revision: legacy.revision,
    });
    expect(getJson).toHaveBeenNthCalledWith(2, "/v2/sessions/timeline?kind=actual&limit=20&offset=1");
  });

  it("retains loaded entries if a later page fails and permits a retry", async () => {
    const getJson = vi.fn().mockResolvedValueOnce(page([v2], 0, 2, 1))
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(page([legacy], 1, 2, null));
    render(<SessionTimeline getJson={getJson} onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ältere Tage laden" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.getAllByRole("heading", { name: "strength" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Ältere Tage laden" }));
    expect(await screen.findByRole("heading", { name: /bisheriger Eintrag/ })).toBeInTheDocument();
  });

  it("opens each session in the tab corresponding to its sport", async () => {
    const entry = structuredClone(v2);
    entry.data.sessions = [
      { session_id: "ride", sport: "cycling", sets: [] },
      { session_id: "other", sport: "swimming", sets: [] },
    ];
    const onOpenV2 = vi.fn();
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([entry], 0, 1, null))}
      onOpenV2={onOpenV2} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rad bearbeiten, Einheit 1" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(entry.date, "ride", "ride");
    fireEvent.click(screen.getByRole("button", { name: "Weitere bearbeiten, Einheit 2" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(entry.date, "other", "other");
  });

  it("shows each actual session and distinguishes unknown values from zero", async () => {
    const entry = structuredClone(v2);
    entry.data.observations = { morning_weight_kg: 78, sleep_h: 7 };
    entry.data.nutrition = { totals_P_g: 0 };
    entry.data.sessions[0].sets = [
      { set_id: "one", recorded_name: "Presse", type: "working", reps: 8, load: { value: 0, unit: "kg" } },
      { set_id: "two", recorded_name: "Presse", type: null, reps: null, load: { value: 20 } },
    ];
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([entry], 0, 1, null))}
      onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    expect(await screen.findByText(/8 Wdh. · Last: 0 kg/)).toBeInTheDocument();
    expect(screen.getByText(/Wdh. unbekannt · Last: 20 \(Einheit unbekannt\)/)).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "strength" })).toHaveLength(2);
    fireEvent.click(screen.getByText("Morgenwerte"));
    fireEvent.click(screen.getByText("Ernährung"));
    expect(screen.getByText("Körpergewicht (kg): 78")).toBeInTheDocument();
    expect(screen.getByText("Protein (g): 0")).toBeInTheDocument();
  });

  it("reports malformed responses instead of displaying an empty history", async () => {
    const getJson = vi.fn().mockResolvedValue({ items: [] });
    render(<SessionTimeline getJson={getJson} onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ungültige Verlaufsdaten");
    expect(screen.queryByText("Keine Tage erfasst.")).not.toBeInTheDocument();
  });

  it("routes an explicit legacy-upgrade conflict to the mixed timeline", async () => {
    const getJson = vi.fn().mockResolvedValue(page([v2], 0, 1, null));
    const onStartEntry = vi.fn();
    render(<AppViewRouter view="progress" getJson={getJson} onStartEntry={onStartEntry}
      historyError={{ code: "SESSION_V2_UPGRADE_REQUIRED" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Kraft bearbeiten, Einheit 1" }));
    expect(onStartEntry).toHaveBeenCalledWith(v2.date, "gym", "one");
    await waitFor(() => expect(getJson).toHaveBeenCalledTimes(1));
  });
});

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
    fireEvent.click(await screen.findByText("Krafttraining und Krafttraining"));
    fireEvent.click(screen.getByRole("button", { name: "Krafttraining bearbeiten, Einheit 1" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(v2.date, "gym", "one");
    fireEvent.click(screen.getByRole("button", { name: "Krafttraining bearbeiten, Einheit 2" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(v2.date, "gym", "two");
    fireEvent.click(screen.getByRole("button", { name: "Ältere Tage laden" }));
    const legacyCard = (await screen.findByText("Gym", { selector: "strong" })).closest("details");
    fireEvent.click(within(legacyCard).getByText("Gym"));
    fireEvent.click(within(legacyCard).getByRole("button", { name: "Bearbeiten" }));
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
    expect(screen.getByText("Krafttraining und Krafttraining")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ältere Tage laden" }));
    expect(await screen.findByText("Gym", { selector: "strong" })).toBeInTheDocument();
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
    fireEvent.click(await screen.findByText("Fahrt und Aktivität"));
    fireEvent.click(screen.getByRole("button", { name: "Fahrt bearbeiten, Einheit 1" }));
    expect(onOpenV2).toHaveBeenLastCalledWith(entry.date, "ride", "ride");
    fireEvent.click(screen.getByRole("button", { name: "Aktivität bearbeiten, Einheit 2" }));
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
    fireEvent.click(await screen.findByText("Krafttraining und Krafttraining"));
    expect(screen.getByText("1 × 8, 0 kg")).toBeInTheDocument();
    expect(screen.getByText("Presse · 20 (Einheit fehlt)")).toBeInTheDocument();
    expect(screen.queryByText(/unbekannt|strength/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Morgenwerte"));
    fireEvent.click(screen.getByText("Ernährung"));
    expect(screen.getByText("78 kg")).toBeInTheDocument();
    expect(screen.getByText("0 g")).toBeInTheDocument();
  });

  it("reports malformed responses instead of displaying an empty history", async () => {
    const getJson = vi.fn().mockResolvedValue({ items: [] });
    render(<SessionTimeline getJson={getJson} onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ungültige Verlaufsdaten");
    expect(screen.queryByText("Keine Tage erfasst.")).not.toBeInTheDocument();
  });

  it("keeps conflicting entries on one day separate, including legacy details and actions", async () => {
    const sameDay = { ...legacy, date: v2.date, data: { ...legacy.data, date: v2.date,
      sleep_h: 7, day_notes: "Alte Notiz" } };
    const onEditLegacy = vi.fn(), onOpenV2 = vi.fn();
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([v2, sameDay], 0, 2, null))}
      onOpenV2={onOpenV2} onEditLegacy={onEditLegacy} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByText("Krafttraining und Krafttraining und Gym"));
    expect(screen.getByText("Alte Notiz")).toBeInTheDocument();
    expect(screen.getByText("7 h")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Krafttraining bearbeiten, Einheit 2" }));
    expect(onOpenV2).toHaveBeenCalledWith(v2.date, "gym", "two");
    fireEvent.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(onEditLegacy).toHaveBeenCalledWith(expect.objectContaining({ id: 7, data: sameDay.data }));
    expect(document.querySelectorAll(".daily-card")).toHaveLength(1);
  });

  it("preserves recorded ride metrics and notes without inventing missing values", async () => {
    const entry = structuredClone(v2);
    entry.data.sessions = [{ session_id: "ride", sport: "cycling", duration_min: 45,
      measured: { NP_W: 200, distance_km: 0 }, notes: "Ruhige Runde", sets: [] }];
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([entry], 0, 1, null))}
      onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByText("Fahrt", { selector: ".daily-title strong" }));
    expect(screen.getByText("Fahrt", { selector: ".daily-title strong" }).closest(".daily-title"))
      .toHaveTextContent("45 min, 200 W NP");
    expect(screen.queryByText("200 W")).not.toBeInTheDocument();
    expect(screen.getByText("0 km")).toBeVisible();
    expect(screen.getByText("Ruhige Runde")).toBeVisible();
    expect(screen.queryByText("Puls im Mittel")).not.toBeInTheDocument();
  });

  it("shows only populated day sections and does not repeat a single session title", async () => {
    const entry = structuredClone(v2);
    entry.data.sessions = [{ session_id: "ride", sport: "cycling", duration_min: 45, sets: [] }];
    entry.data.observations = { sleep_h: 7.5, morning_weight_kg: 78.2 };
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([entry], 0, 1, null))}
      onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByText("Fahrt", { selector: ".daily-title strong" }));
    expect(screen.getAllByText("Fahrt")).toHaveLength(1);
    expect(screen.queryByText("Ernährung")).not.toBeInTheDocument();
    expect(screen.queryByText("Körperumfänge")).not.toBeInTheDocument();
    expect(screen.queryByText("Ergänzungen")).not.toBeInTheDocument();
    const details = screen.getByText("Morgenwerte").closest("details");
    expect(details).toHaveClass("more");
    fireEvent.click(within(details).getByText("Morgenwerte"));
    const sleep = within(details).getByText("Schlaf").closest("div");
    const weight = within(details).getByText("Körpergewicht").closest("div");
    expect(within(sleep).getByText("7,5 h").tagName).toBe("DD");
    expect(within(weight).getByText("78,2 kg").tagName).toBe("DD");
    expect(sleep.closest("dl")).toHaveClass("rows");
  });

  it("omits NP and RPE only when the corresponding summary already shows them", async () => {
    const modern = structuredClone(v2);
    modern.data.sessions = [{ session_id: "ride", sport: "cycling", duration_min: 90,
      measured: { NP_W: 174, RPE: 5, distance_km: 40 }, sets: [] }];
    const old = { ...legacy, data: { date: legacy.date,
      ride: { done: true, duration_min: 90, NP_W: 174, RPE: 5, distance_km: 40 } } };
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([modern, old], 0, 2, null))}
      onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    const cards = await screen.findAllByText("Fahrt", { selector: ".daily-title strong" });
    for (const title of cards) fireEvent.click(title);
    const modernCard = cards[0].closest(".daily-card"), oldCard = cards[1].closest(".daily-card");
    expect(within(modernCard).getByText(/90 min, 174 W NP, RPE 5/)).toBeVisible();
    expect(within(modernCard).queryByText("NP", { selector: "dt" })).not.toBeInTheDocument();
    expect(within(modernCard).queryByText("RPE", { selector: "dt" })).not.toBeInTheDocument();
    expect(within(modernCard).getByText("40 km")).toBeVisible();
    expect(within(oldCard).queryByText("NP", { selector: "dt" })).not.toBeInTheDocument();
    expect(within(oldCard).getByText("RPE", { selector: "dt" })).toBeVisible();
    expect(within(oldCard).getByText("5", { selector: "dd" })).toBeVisible();
  });

  it("keeps measured values in details when they are absent from the summary", async () => {
    const entry = structuredClone(v2);
    entry.data.sessions = [{ session_id: "other", sport: "other",
      measured: { NP_W: 174, RPE: 5 }, sets: [] }];
    render(<SessionTimeline getJson={vi.fn().mockResolvedValue(page([entry], 0, 1, null))}
      onOpenV2={vi.fn()} onEditLegacy={vi.fn()} onDeleteLegacy={vi.fn()} />);
    fireEvent.click(await screen.findByText("Aktivität", { selector: ".daily-title strong" }));
    expect(screen.getByText("174 W")).toBeVisible();
    expect(screen.getByText("RPE", { selector: "dt" })).toBeVisible();
    expect(screen.getByText("5", { selector: "dd" })).toBeVisible();
  });

  it("routes an explicit legacy-upgrade conflict to the mixed timeline", async () => {
    const getJson = vi.fn().mockResolvedValue(page([v2], 0, 1, null));
    const onStartEntry = vi.fn();
    render(<AppViewRouter view="progress" getJson={getJson} onStartEntry={onStartEntry}
      historyError={{ code: "SESSION_V2_UPGRADE_REQUIRED" }} />);
    fireEvent.click(await screen.findByText("Krafttraining und Krafttraining"));
    fireEvent.click(screen.getByRole("button", { name: "Krafttraining bearbeiten, Einheit 1" }));
    expect(onStartEntry).toHaveBeenCalledWith(v2.date, "gym", "one");
    await waitFor(() => expect(getJson).toHaveBeenCalledTimes(1));
  });
});

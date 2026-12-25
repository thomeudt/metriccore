import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SessionWorkoutSync from "./SessionWorkoutSync.jsx";

afterEach(() => vi.restoreAllMocks());

it("requires explicit confirmation before sending an existing event", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const onSync = vi.fn().mockResolvedValue(undefined);
  render(<SessionWorkoutSync date="2026-12-25" disabled={false} getJson={vi.fn()} onSync={onSync}
    session={{ session_id: "ride", workout_link: { workout_id: "wk", event_id: 8 } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Workout an Intervals übertragen" }));
  expect(onSync).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Workout an Intervals übertragen" }));
  await waitFor(() => expect(onSync).toHaveBeenCalledWith(null));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("manuelle Änderungen"));
});

it("shows an uncertain outcome and confirms reconciliation with an explicit event ID", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const onSync = vi.fn().mockResolvedValue(undefined);
  const getJson = vi.fn().mockResolvedValue({ operation: {
    state: "uncertain", operation_id: "op-1", athlete_id: "athlete",
    uid: "stable-uid", date: "2026-12-25", event_id: null,
  } });
  render(<SessionWorkoutSync date="2026-12-25" disabled={false} getJson={getJson} onSync={onSync}
    session={{ session_id: "ride", workout_link: { workout_id: "wk" } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Übertragungsstatus prüfen" }));
  expect(await screen.findByText(/stable-uid/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ereignis abgleichen" }));
  expect(onSync).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Intervals-Ereignis-ID für Abgleich"), { target: { value: "17" } });
  fireEvent.click(screen.getByRole("button", { name: "Ereignis abgleichen" }));
  await waitFor(() => expect(onSync).toHaveBeenCalledWith(17));
  expect(getJson).toHaveBeenCalledWith("/v2/sessions/plans/2026-12-25/sessions/ride/workout-sync");
});

it("requires approval to delete the reviewed event and can reconcile an uncertain deletion", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const onDelete = vi.fn().mockResolvedValue(undefined);
  const getJson = vi.fn(async (path) => path === "/integrations/intervals"
    ? { connected: true, athleteId: "athlete" }
    : { operation: {
      state: "uncertain", operation_id: "op-1", athlete_id: "athlete", operation_kind: "delete", uid: "stable-uid",
      date: "2026-12-25", event_id: 17,
    } });
  render(<SessionWorkoutSync date="2026-12-25" disabled={false} getJson={getJson}
    onSync={vi.fn()} onDelete={onDelete}
    session={{ session_id: "ride", workout_link: {
      workout_id: "wk", provider: "intervals", uid: "stable-uid", event_id: 17,
    } }} />);
  const remove = screen.getByRole("button", { name: "Intervals-Ereignis löschen" });
  fireEvent.click(remove);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(onDelete).not.toHaveBeenCalled();
  fireEvent.click(remove);
  await waitFor(() => expect(onDelete).toHaveBeenCalledWith(null, "athlete"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Das lokale Workout bleibt erhalten"));
  fireEvent.click(screen.getByRole("button", { name: "Übertragungsstatus prüfen" }));
  expect(await screen.findByText(/Vorgang: Löschen/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Intervals-Ereignis-ID für Abgleich"), { target: { value: "17" } });
  fireEvent.click(screen.getByRole("button", { name: "Ereignis abgleichen" }));
  await waitFor(() => expect(onDelete).toHaveBeenCalledWith(17, null));
});

it("requires explicit risk acceptance to manually release an interrupted operation", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const onManualRelease = vi.fn().mockResolvedValue({ released: true, external_outcome: "unknown" });
  render(<SessionWorkoutSync date="2026-12-25" disabled={false}
    onSync={vi.fn()} onManualRelease={onManualRelease}
    getJson={vi.fn().mockResolvedValue({ operation: {
      state: "inflight", operation_id: "op-1", uid: "stable", date: "2026-12-25", athlete_id: "athlete",
    } })} session={{ session_id: "ride", workout_link: { workout_id: "wk" } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Übertragungsstatus prüfen" }));
  const release = await screen.findByRole("button", { name: "Nach Prüfung manuell freigeben" });
  fireEvent.click(release);
  expect(onManualRelease).not.toHaveBeenCalled();
  fireEvent.click(release);
  await waitFor(() => expect(onManualRelease).toHaveBeenCalledWith("op-1"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Duplikate"));
  expect(await screen.findByText(/externe Ausgang bleibt unbekannt/)).toBeInTheDocument();
});

it("cancels a prepared operation only after approval and confirmed server response", async () => {
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const onCancelPrepared = vi.fn().mockResolvedValue({ cancelled: true });
  render(<SessionWorkoutSync date="2026-12-25" disabled={false}
    onSync={vi.fn()} onCancelPrepared={onCancelPrepared}
    getJson={vi.fn().mockResolvedValue({ operation: {
      state: "prepared", operation_id: "op-1", athlete_id: "athlete", uid: "u", date: "2026-12-25",
    } })}
    session={{ session_id: "ride", workout_link: { workout_id: "wk" } }} />);
  fireEvent.click(screen.getByRole("button", { name: "Übertragungsstatus prüfen" }));
  const cancel = await screen.findByRole("button", { name: "Vorbereitung abbrechen" });
  fireEvent.click(cancel);
  expect(onCancelPrepared).not.toHaveBeenCalled();
  fireEvent.click(cancel);
  await waitFor(() => expect(onCancelPrepared).toHaveBeenCalledWith("op-1"));
  expect(await screen.findByText(/Status: failed/)).toBeInTheDocument();
});

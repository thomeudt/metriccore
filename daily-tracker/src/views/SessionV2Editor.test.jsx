import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SessionV2Editor from "./SessionV2Editor.jsx";

const date = "2026-03-02";
const plan = { version: "DAY_PLAN v2", date, status: "planned", nutrition: { preserved: true }, sessions: [
  { session_id: "one", sport: "strength", objective: "Kraft", exercises: [] },
  { session_id: "two", sport: "strength", exercises: [] },
] };
const actual = { version: "DAILY_ACTUALS v2", date, observations: { sleep_h: 7 }, sessions: [
  { session_id: "done", sport: "strength", planned_session_id: "one", sets: [
    { set_id: "set", recorded_name: "Presse", reps: null, load: { value: null, unit: "stack", convention: "machine" } },
  ] },
] };
let props;

beforeEach(() => {
  props = {
    date,
    getJson: vi.fn(async (path) => path.includes("/plans/")
      ? { day: structuredClone(plan), revision: 3 } : { day: structuredClone(actual), revision: 4 }),
    putJson: vi.fn(async (_path, day) => ({ day, revision: 5 })),
    postJson: vi.fn(),
    onDirtyChange: vi.fn(), onBusyChange: vi.fn(), onClose: vi.fn(),
  };
});

describe("versioned session editor", () => {
  it("preserves multiple sessions and day-level data while saving with the expected revision", async () => {
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Ziel 1"), { target: { value: "Technik" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const [path, saved, headers] = props.putJson.mock.calls[0];
    expect(path).toBe(`/v2/sessions/plans/${date}`);
    expect(headers).toEqual({ "If-Match": "3" });
    expect(saved).toMatchObject({ nutrition: { preserved: true }, sessions: [
      { session_id: "one", objective: "Technik" }, { session_id: "two", sport: "strength" },
    ] });
  });

  it("links actual sessions explicitly and retains unknown measurements and load conventions", async () => {
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Geplante Einheit 1"), { target: { value: "two" } });
    const actualSection = screen.getByRole("heading", { name: "Erfasst", level: 2 }).closest("section");
    fireEvent.click(within(actualSection).getByRole("button", { name: "Erfasst speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1]).toMatchObject({
      observations: { sleep_h: 7 },
      sessions: [{ planned_session_id: "two", sets: [{ reps: null, load: { unit: "stack", convention: "machine" } }] }],
    });
    expect(props.putJson.mock.calls[0][2]).toEqual({ "If-Match": "4" });
  });

  it("edits day-level values without inventing unknown nutrition or replacing other fields", async () => {
    const result = structuredClone(actual);
    result.observations = { sleep_h: 7, custom: "preserve" };
    result.nutrition = { custom: "keep", totals_P_g: 120 };
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: structuredClone(plan), revision: 3 } : { day: result, revision: 4 });
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByText("Morgenwerte"));
    fireEvent.change(screen.getByLabelText("Erfasst · Schlaf (h)"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Erfasst · Energie"), { target: { value: "fit" } });
    fireEvent.click(screen.getByText("Ernährung"));
    fireEvent.change(screen.getByLabelText("Erfasst · Protein (g)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1]).toMatchObject({
      observations: { sleep_h: 0, custom: "preserve", morning_check: { energy: "fit" } },
      nutrition: { totals_P_g: null, custom: "keep" },
    });
    expect(props.putJson.mock.calls[0][1].nutrition).not.toHaveProperty("totals_C_g");
  });

  it("does not overwrite unsupported nested day data and rejects new out-of-range values", async () => {
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: { ...structuredClone(plan), nutrition: { day_targets: "legacy value" } }, revision: 3 }
      : { day: structuredClone(actual), revision: 4 });
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByText("Ernährungsplan"));
    expect(screen.getByText(/Protein-Ziel.*Gespeichertes Format/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Morgenwerte"));
    fireEvent.change(screen.getByLabelText("Erfasst · Schlaf (h)"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
    expect(screen.getByText("Ungültiger Wert: Schlaf (h).")).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it("edits and removes prescriptions without inventing unknown values", async () => {
    render(<SessionV2Editor {...props} />);
    await screen.findByLabelText("Ziel 1");
    const firstPlan = screen.getByRole("heading", { name: "Plan 1" }).closest("section");
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Übung hinzufügen" }));
    fireEvent.change(within(firstPlan).getByLabelText("Übung 1.1"), { target: { value: "Presse" } });
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Satzvorgabe hinzufügen" }));
    fireEvent.change(within(firstPlan).getByLabelText("Wiederholungen min 1.1.1"), { target: { value: "8" } });
    fireEvent.change(within(firstPlan).getByLabelText("Lastkonvention 1.1.1"), { target: { value: "machine" } });
    fireEvent.change(within(firstPlan).getByLabelText("RIR 1.1.1"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].exercises[0]).toEqual({
      recorded_name: "Presse",
      sets: [{ type: null, count: 1, reps: { min: 8, max: null }, load: { convention: "machine" }, rir: 2 }],
    });
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Satzvorgabe entfernen" }));
    expect(within(firstPlan).queryByLabelText("RIR 1.1.1")).not.toBeInTheDocument();
  });

  it("adds a planned exercise to an explicitly linked actual without guessing measurements", async () => {
    const savedPlan = structuredClone(plan);
    savedPlan.sessions[0].exercises.push({
      exercise_id: "lat-pulldown", recorded_name: "Latzug", sets: [{ type: "working", count: 3 }],
    });
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: savedPlan, revision: 3 } : { day: structuredClone(actual), revision: 4 });
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Satz aus Plan übernehmen: Latzug" }));
    fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const added = props.putJson.mock.calls[0][1].sessions[0].sets[1];
    expect(added).toMatchObject({ exercise_id: "lat-pulldown", recorded_name: "Latzug" });
    expect(added).not.toHaveProperty("reps");
    expect(added).not.toHaveProperty("load");
    expect(added).not.toHaveProperty("type");
  });

  it("shows the recorded variant movement and keeps drafts and timer on browser back", async () => {
    window.history.replaceState({ view: "sessions-v2", depth: 0 }, "");
    const savedActual = structuredClone(actual);
    Object.assign(savedActual.sessions[0].sets[0], {
      recorded_name: "Latzug neutral", exercise_id: "lat-pulldown", variant_id: "neutral-grip",
    });
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [{
        id: "lat-pulldown", variants: [{ id: "neutral-grip", visualization_id: "lat-pulldown-neutral-grip" }],
      }] } };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 } : { day: savedActual, revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Wiederholungen 1.1"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz abgeschlossen · Pause starten" }));
    fireEvent.click(screen.getByRole("button", { name: "Bewegung für Latzug neutral ansehen" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("heading", { name: "Latzug neutral" })).toBeInTheDocument();
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Wiederholungen 1.1")).toHaveValue(8);
    expect(screen.getByRole("timer")).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("reports an unavailable variant instead of guessing its movement", async () => {
    const savedActual = structuredClone(actual);
    Object.assign(savedActual.sessions[0].sets[0], { exercise_id: "lat-pulldown", variant_id: "unknown" });
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [{ id: "lat-pulldown", variants: [] }] } };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 } : { day: savedActual, revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Bewegung für Presse ansehen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("keine passende Bewegungsansicht");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reports malformed nested session data instead of rendering it as a valid day", async () => {
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: { ...structuredClone(plan), sessions: [{ session_id: "bad", sport: "strength" }] }, revision: 3 }
      : { day: structuredClone(actual), revision: 4 });
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ungültige Antwort vom Server");
    expect(await screen.findByLabelText("Geplante Einheit 1")).toBeInTheDocument();
  });

  it("retains the draft on conflict and does not submit twice", async () => {
    let reject;
    props.putJson.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Ziel 1"), { target: { value: "Entwurf" } });
    const save = screen.getByRole("button", { name: "Plan speichern" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(props.putJson).toHaveBeenCalledTimes(1);
    reject(Object.assign(new Error("conflict"), { status: 409 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Eingaben sind erhalten");
    expect(screen.getByLabelText("Ziel 1")).toHaveValue("Entwurf");
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("only discards a conflicted draft after confirmation and preserves the other draft", async () => {
    props.putJson.mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      render(<SessionV2Editor {...props} />);
      fireEvent.change(await screen.findByLabelText("Ziel 1"), { target: { value: "Planentwurf" } });
      fireEvent.change(await screen.findByLabelText("Geplante Einheit 1"), { target: { value: "two" } });
      fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
      const reload = await screen.findByRole("button", { name: "Plan neu laden" });
      fireEvent.click(reload);
      expect(screen.getByLabelText("Ziel 1")).toHaveValue("Planentwurf");
      fireEvent.click(reload);
      await waitFor(() => expect(screen.getByLabelText("Ziel 1")).toHaveValue("Kraft"));
      expect(screen.getByLabelText("Geplante Einheit 1")).toHaveValue("two");
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    } finally {
      confirm.mockRestore();
    }
  });

  it("renders a successful response without waiting for the other request", async () => {
    props.getJson.mockImplementation((path) => path.includes("/plans/")
      ? new Promise(() => {}) : Promise.resolve({ day: structuredClone(actual), revision: 4 }));
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByLabelText("Geplante Einheit 1")).toHaveValue("one");
    expect(screen.getByText("Wird geladen …")).toBeInTheDocument();
  });

  it("does not lose an independently loaded plan when an actual save finishes later", async () => {
    let resolvePlan;
    let resolveSave;
    props.getJson.mockImplementation((path) => path.includes("/plans/")
      ? new Promise((resolve) => { resolvePlan = resolve; })
      : Promise.resolve({ day: structuredClone(actual), revision: 4 }));
    props.putJson.mockImplementation((_path, day) => new Promise((resolve) => {
      resolveSave = () => resolve({ day, revision: 5 });
    }));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Geplante Einheit 1"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
    resolvePlan({ day: structuredClone(plan), revision: 3 });
    expect(await screen.findByLabelText("Ziel 1")).toHaveValue("Kraft");
    resolveSave();
    await screen.findByText("Erfasst gespeichert.");
    expect(screen.getByLabelText("Ziel 1")).toHaveValue("Kraft");
  });

  it("shows a legacy conflict without preventing independent actual editing", async () => {
    props.getJson.mockImplementation(async (path) => {
      if (path.includes("/plans/")) throw Object.assign(new Error("Legacy-Tag vorhanden"), { status: 409 });
      return { day: structuredClone(actual), revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Legacy-Tag vorhanden");
    expect(await screen.findByLabelText("Geplante Einheit 1")).toHaveValue("one");
    expect(screen.queryByRole("button", { name: "Plan speichern" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Erfasst speichern" })).toBeEnabled();
  });

  it("shows affected links before explicitly confirming a revision-checked move", async () => {
    const destination = "2026-03-03";
    const affectedLinks = [{
      session_id: "one", from: date, to: destination,
      workout_link: { workout_id: "workout", uid: "u", provider: "intervals", event_id: 7 },
      scheduled_event: { date, workout_id: "workout", event_id: 7 },
      linked_actuals: [{ date, session_id: "done" }],
    }];
    props.getJson.mockImplementation(async (path) => path.endsWith(destination)
      ? { day: null, revision: 0 }
      : path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(actual), revision: 4 });
    props.postJson.mockResolvedValueOnce({ affectedLinks, warning: "External events are not moved." })
      .mockResolvedValueOnce({
        day: { ...structuredClone(plan), date: destination }, revision: 6,
        swappedDay: null, swappedRevision: null, affectedLinks,
      });
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Zieldatum"), { target: { value: destination } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    expect(await screen.findByText(/Gespeichertes Ereignis: 7/)).toBeInTheDocument();
    expect(screen.getByText(/Verknüpfte Einheit: done/)).toBeInTheDocument();
    expect(screen.getByText(/nicht live geprüft/)).toBeInTheDocument();
    expect(props.postJson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Verschieben bestätigen" }));
    await screen.findByText(/Plan nach 2026-03-03 verschoben/);
    expect(props.postJson).toHaveBeenNthCalledWith(2, `/v2/sessions/plans/${date}/move`, {
      destination, targetRevision: 0, swap: false, affectedLinks,
    }, { "If-Match": "3" });
    expect(screen.getByLabelText("Geplante Einheit 1")).toHaveValue("one");
  });

  it("does not preview a move while either day has unsaved edits", async () => {
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Geplante Einheit 1"), { target: { value: "two" } });
    fireEvent.change(await screen.findByLabelText("Zieldatum"), { target: { value: "2026-03-03" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Speichere zuerst alle Änderungen");
    expect(props.postJson).not.toHaveBeenCalled();
  });

  it("requires reloading after a move with an uncertain outcome", async () => {
    const destination = "2026-03-03";
    props.getJson.mockImplementation(async (path) => path.endsWith(destination)
      ? { day: null, revision: 0 }
      : path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(actual), revision: 4 });
    props.postJson.mockResolvedValueOnce({ affectedLinks: [], warning: "External events are not moved." })
      .mockRejectedValueOnce(new Error("offline"));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Zieldatum"), { target: { value: destination } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Verschieben bestätigen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Lade den Plan neu");
    expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Plan neu laden" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeEnabled());
  });

  it("changes a workout reference only after confirmation and preserves the actual draft", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const link = { workout_id: "workout", uid: "u", provider: "intervals", event_id: 7 };
    props.putJson.mockResolvedValue({
      day: { ...structuredClone(plan), sessions: [{ ...plan.sessions[0], workout_link: link }, plan.sessions[1]] },
      revision: 6,
    });
    try {
      render(<SessionV2Editor {...props} />);
      fireEvent.change(await screen.findByLabelText("Geplante Einheit 1"), { target: { value: "two" } });
      const session = screen.getByRole("heading", { name: "Plan 1" }).closest("section");
      fireEvent.click(within(session).getByText("Workout-Verknüpfung bearbeiten"));
      fireEvent.change(within(session).getByLabelText("Workout-ID"), { target: { value: "workout" } });
      fireEvent.change(within(session).getByLabelText("Intervals-UID (optional)"), { target: { value: "u" } });
      fireEvent.change(within(session).getByLabelText("Intervals-Ereignis-ID (optional)"), { target: { value: "7" } });
      fireEvent.click(within(session).getByRole("button", { name: "Referenz speichern" }));
      expect(props.putJson).not.toHaveBeenCalled();
      fireEvent.click(within(session).getByRole("button", { name: "Referenz speichern" }));
      expect(await screen.findByText(/Workout-Referenz gespeichert/)).toBeInTheDocument();
      expect(props.putJson).toHaveBeenCalledWith(
        `/v2/sessions/plans/${date}/sessions/one/workout-link`, { link }, { "If-Match": "3" });
      expect(screen.getByLabelText("Geplante Einheit 1")).toHaveValue("two");
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    } finally {
      confirm.mockRestore();
    }
  });

  it("tracks unsaved workout-reference edits and prevents moving until they are cleared", async () => {
    render(<SessionV2Editor {...props} />);
    const session = (await screen.findByRole("heading", { name: "Plan 1" })).closest("section");
    fireEvent.click(within(session).getByText("Workout-Verknüpfung bearbeiten"));
    const input = within(session).getByLabelText("Workout-ID");
    fireEvent.change(input, { target: { value: "draft" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText("Zieldatum"), { target: { value: "2026-03-03" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Speichere zuerst alle Änderungen");
    expect(props.postJson).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("adds a catalog variant as a separate actual set and starts a rest timer", async () => {
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path === "/exercises" ? {
      personal: [], catalog: { exercises: [{
        id: "lat-pulldown", name: { de: "Latzug", en: "Lat Pulldown" }, aliases: [],
        primary_muscles: [], equipment: [], description: "",
        variants: [{ id: "neutral", name: { de: "Latzug neutral", en: "Neutral grip" },
          aliases: [], mechanical_difference: "Neutralgriff" }],
      }] },
    } : getDay(path));
    render(<SessionV2Editor {...props} />);
    const session = (await screen.findByRole("heading", { name: "Erfasst 1" })).closest("section");
    fireEvent.click(within(session).getByRole("button", { name: "Übung aus Bibliothek wählen" }));
    fireEvent.change(within(session).getByLabelText("Weitere Übung"), { target: { value: "neutral" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(await within(session).findByRole("button", { name: /Latzug neutral/ }));
    fireEvent.click(within(session).getByRole("button", { name: "Hinzufügen" }));
    expect(within(session).getByLabelText("Übung 1.2")).toHaveValue("Latzug neutral");
    fireEvent.click(within(session).getAllByRole("button", { name: "Satz abgeschlossen · Pause starten" })[1]);
    expect(within(session).getByRole("timer")).toHaveTextContent("Pause 0:00");
    fireEvent.click(within(session).getAllByRole("button", { name: "Weiterer Satz dieser Übung" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const sets = props.putJson.mock.calls[0][1].sessions[0].sets;
    expect(sets[1]).toMatchObject({ recorded_name: "Latzug neutral", exercise_id: "lat-pulldown", variant_id: "neutral" });
    expect(sets[1]).not.toHaveProperty("reps");
    expect(sets[2]).toMatchObject({ recorded_name: "Latzug neutral", exercise_id: "lat-pulldown", variant_id: "neutral" });
    expect(sets[1].set_id).not.toBe(sets[2].set_id);
  });

  it("does not discard an unfinished exercise selection without confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    props.getJson = vi.fn(async (path) => path === "/exercises"
      ? { catalog: { exercises: [] }, personal: [] }
      : path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(actual), revision: 4 });
    try {
      render(<SessionV2Editor {...props} />);
      const session = (await screen.findByRole("heading", { name: "Erfasst 1" })).closest("section");
      fireEvent.click(within(session).getByRole("button", { name: "Übung aus Bibliothek wählen" }));
      fireEvent.change(within(session).getByLabelText("Weitere Übung"), { target: { value: "Entwurf" } });
      fireEvent.click(within(session).getByRole("button", { name: "Übungsauswahl schließen" }));
      expect(within(session).getByLabelText("Weitere Übung")).toHaveValue("Entwurf");
      fireEvent.click(screen.getByRole("button", { name: "Erfasst speichern" }));
      expect(props.putJson).not.toHaveBeenCalled();
      expect(await screen.findByRole("alert")).toHaveTextContent("Übung zuerst hinzufügen");
    } finally {
      confirm.mockRestore();
    }
  });

  it("reports unavailable secure IDs without discarding the exercise selection", async () => {
    props.getJson = vi.fn(async (path) => path === "/exercises"
      ? { catalog: { exercises: [] }, personal: [] }
      : path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(actual), revision: 4 });
    vi.stubGlobal("crypto", {});
    try {
      render(<SessionV2Editor {...props} />);
      const session = (await screen.findByRole("heading", { name: "Erfasst 1" })).closest("section");
      fireEvent.click(within(session).getByRole("button", { name: "Übung aus Bibliothek wählen" }));
      fireEvent.change(within(session).getByLabelText("Weitere Übung"), { target: { value: "Mein Satz" } });
      fireEvent.click(within(session).getByRole("button", { name: "Hinzufügen" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Sichere Kennungen sind nicht verfügbar");
      expect(within(session).getByLabelText("Weitere Übung")).toHaveValue("Mein Satz");
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("requires reloading the plan after an uncertain workout-link result", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    props.putJson.mockRejectedValue(new Error("offline"));
    try {
      render(<SessionV2Editor {...props} />);
      const session = (await screen.findByRole("heading", { name: "Plan 1" })).closest("section");
      fireEvent.click(within(session).getByText("Workout-Verknüpfung bearbeiten"));
      fireEvent.change(within(session).getByLabelText("Workout-ID"), { target: { value: "workout" } });
      fireEvent.click(within(session).getByRole("button", { name: "Referenz speichern" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Lade den Plan neu");
      expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Plan neu laden" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeEnabled());
    } finally {
      confirm.mockRestore();
    }
  });
});

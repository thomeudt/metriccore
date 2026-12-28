import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function saveButton(kind) {
  const heading = screen.queryByRole("heading", {
    name: kind === "plans" ? "Training" : "Trainingseinträge", level: 2,
  });
  return within(heading?.closest("section") ?? document.body).getAllByRole("button", { name: "Speichern" })
    .find((button) => button.classList.contains("primary"));
}

async function waitForLogger() {
  const weight = await screen.findByLabelText("Gewicht");
  await waitFor(() => expect(weight).toBeEnabled());
  return weight;
}

beforeEach(() => {
  sessionStorage.clear();
  props = {
    date, draftOwner: "test-user",
    getJson: vi.fn(async (path) => path.includes("/plans/")
      ? { day: structuredClone(plan), revision: 3 } : { day: structuredClone(actual), revision: 4 }),
    putJson: vi.fn(async (_path, day) => ({ day, revision: 5 })),
    postJson: vi.fn(),
    onDirtyChange: vi.fn(), onBusyChange: vi.fn(), onClose: vi.fn(),
  };
});
afterEach(() => vi.restoreAllMocks());

describe("versioned session editor", () => {
  it("focuses the selected planned unit when opening the plan editor", async () => {
    render(<SessionV2Editor {...props} planOnly initialSessionId="two" />);
    const target = await screen.findByLabelText("Ziel, Einheit 2");
    await waitFor(() => expect(target).toHaveFocus());
    expect(screen.getByLabelText("Ziel, Einheit 1")).toBeVisible();
  });

  it("shows only the selected planned unit when starting a session", async () => {
    render(<SessionV2Editor {...props} entryMode focus="gym" initialSessionId="two" />);
    expect(await screen.findByText("Geplant: Kraft")).toBeVisible();
    expect(screen.queryByText("Geplant: Kraft ·")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Training starten" })).toHaveLength(1);
    expect(screen.queryByText("Einheit bereits erfasst")).not.toBeInTheDocument();
  });

  function followUpEditor(sets, extraProps = {}) {
    const stored = structuredClone(actual);
    stored.sessions[0].sets = sets;
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    return render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} {...extraProps} />);
  }

  it("follow-up: assigns kg to newly entered loads but preserves other units and empty loads", async () => {
    followUpEditor([
      { set_id: "new", recorded_name: "Presse" },
      { set_id: "other", recorded_name: "Presse", load: { value: 20, unit: "lb" } },
      { set_id: "empty", recorded_name: "Presse" },
    ]);
    fireEvent.change(await screen.findByLabelText("Last, Satz 1, Einheit 1"), { target: { value: "82.5" } });
    fireEvent.change(screen.getByLabelText("Last, Satz 2, Einheit 1"), { target: { value: "21" } });
    fireEvent.change(screen.getByLabelText("Last, Satz 3, Einheit 1"), { target: { value: "" } });
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const sets = props.putJson.mock.calls[0][1].sessions[0].sets;
    expect(sets[0].load).toEqual({ value: 82.5, unit: "kg" });
    expect(sets[1].load).toEqual({ value: 21, unit: "lb" });
    expect(sets[2].load?.unit).toBeUndefined();
  });

  it("follow-up: requires explicit kg adoption for a stored load without a unit", async () => {
    followUpEditor([{ set_id: "missing", recorded_name: "Presse", load: { value: 80 } }]);
    expect(await screen.findByText("Einheit fehlt")).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Last, Satz 1, Einheit 1"), { target: { value: "81" } });
    expect(screen.getByText("Einheit fehlt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "kg übernehmen" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets[0].load).toEqual({ value: 81, unit: "kg" });
  });

  it("follow-up: copies the last exercise and its identifiers when adding a set", async () => {
    followUpEditor([{ set_id: "previous", recorded_name: "Presse", exercise_id: "exercise" }]);
    fireEvent.click(await screen.findByRole("button", { name: "Satz hinzufügen" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets[1]).toMatchObject({
      recorded_name: "Presse", exercise_id: "exercise",
    });
    expect(screen.getByRole("button", { name: "Satz beginnen" })).toBeInTheDocument();
  });

  it("follow-up: opens exercise selection instead of adding an unnamed first set", async () => {
    followUpEditor([]);
    fireEvent.click(await screen.findByRole("button", { name: "Satz hinzufügen" }));
    expect(await screen.findByLabelText("Weitere Übung")).toBeInTheDocument();
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets).toEqual([]);
  });

  it("follow-up: does not copy an unnamed last exercise", async () => {
    followUpEditor([{ set_id: "unnamed", recorded_name: null }]);
    fireEvent.click(await screen.findByRole("button", { name: "Satz hinzufügen" }));
    expect(screen.getByLabelText("Weitere Übung")).toHaveFocus();
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets).toEqual([{ set_id: "unnamed", recorded_name: null }]);
  });

  it("follow-up: keeps compatible sets usable and preserves the order and identity of incompatible sets", async () => {
    let revision = 4;
    props.putJson.mockImplementation(async (_path, day) => ({ day, revision: ++revision }));
    followUpEditor([
      { set_id: "bad", recorded_name: "Anders", load: { value: 30, unit: "lb" } },
      { set_id: "good", recorded_name: "Presse" },
    ]);
    expect(await screen.findByRole("button", { name: "Satz beginnen" })).toBeInTheDocument();
    expect(screen.getByText(/Satzlogger benötigt Übungsnamen und Lasten in kg/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets).toMatchObject([
      { set_id: "bad", load: { value: 30, unit: "lb" } },
      { set_id: "good", reps: 8, load: { value: 40, unit: "kg" } },
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(2));
    expect(props.putJson.mock.calls[1][1].sessions[0].sets).toEqual([
      { set_id: "bad", recorded_name: "Anders", load: { value: 30, unit: "lb" } },
      { set_id: "good", recorded_name: "Presse" },
    ]);
  });

  it("follow-up: retains the selected set and its draft when another set becomes compatible", async () => {
    followUpEditor([
      { set_id: "missing", recorded_name: "Kniebeuge", load: { value: 80 } },
      { set_id: "first", recorded_name: "Rudern" },
      { set_id: "selected", recorded_name: "Presse" },
    ]);
    fireEvent.click(await screen.findByRole("button", { name: /Presse.*0 von 1 Sätzen/ }));
    fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "kg übernehmen" }));
    expect(screen.getByRole("heading", { name: "Presse" })).toBeVisible();
    expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
  });

  it("follow-up: inserts a copied set next to its exercise without moving incompatible sets", async () => {
    followUpEditor([
      { set_id: "first", recorded_name: "Presse" },
      { set_id: "bad", recorded_name: "Anders", load: { value: 30, unit: "lb" } },
      { set_id: "last", recorded_name: "Rudern" },
    ]);
    await waitFor(() => expect(screen.getByLabelText("Gewicht")).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Satz für Presse hinzufügen" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const sets = props.putJson.mock.calls[0][1].sessions[0].sets;
    expect(sets.map((set) => set.set_id)).toEqual(["first", expect.any(String), "bad", "last"]);
    expect(sets[1].recorded_name).toBe("Presse");
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])(
    "saves an extra set after the last planned set (already completed: %s, with load: %s)", async (alreadyCompleted, withLoad) => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    let server = structuredClone(actual);
    server.sessions[0].sets = [{
      set_id: "planned", recorded_name: "Presse",
      ...(alreadyCompleted ? { reps: 8, load: { value: 40, unit: "kg" }, rir: 2 } : {}),
    }];
    let revision = 4;
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(server), revision };
    });
    props.putJson.mockImplementation(async (_path, day) => {
      server = structuredClone(day);
      return { day: structuredClone(server), revision: ++revision };
    });
    const mounted = render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    if (!alreadyCompleted) {
      fireEvent.change(await waitForLogger(), { target: { value: "40" } });
      fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
      fireEvent.click(screen.getByRole("button", { name: "2" }));
      fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(await within(dialog).findByRole("button", { name: "Fertig" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    } else {
      await screen.findByText("Alle Sätze fertig");
      await waitFor(() => expect(screen.queryByText("Frühere Leistungen werden geladen …")).not.toBeInTheDocument());
    }
    fireEvent.click(screen.getByRole("button", { name: "Satz für Presse hinzufügen" }));
    fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: withLoad ? "42.5" : "" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    expect(screen.getByRole("button", { name: "Satz fertig" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("button", { name: "Fertig" });
    expect(server.sessions[0].sets).toMatchObject([
      { set_id: "planned", reps: 8, load: { value: 40, unit: "kg" }, rir: 2 },
      { set_id: expect.any(String), recorded_name: "Presse", reps: 10, rir: 3 },
    ]);
    expect(server.sessions[0].sets[1].load).toEqual(withLoad ? { value: 42.5, unit: "kg" } : undefined);
    mounted.unmount();
    window.history.replaceState({ view: "form", depth: 0 }, "");
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    await screen.findByText("Alle Sätze fertig");
    expect(screen.getByRole("img", { name: "2 von 2 Sätzen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Wiederholungen, Satz 2, Einheit 1")).toHaveValue(10);
    expect(screen.getByLabelText("RIR, Satz 2, Einheit 1")).toHaveValue(3);
    expect(screen.getByLabelText("Last, Satz 2, Einheit 1")).toHaveValue(withLoad ? "42,5" : "");
  });

  it("disables adding a set until the history has loaded", async () => {
    let finishHistory;
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [{ set_id: "one", recorded_name: "Presse", reps: 8, load: { value: 40, unit: "kg" } }];
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return new Promise((resolve) => { finishHistory = resolve; });
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    const add = await screen.findByRole("button", { name: "Satz für Presse hinzufügen" });
    expect(add).toBeDisabled();
    await act(async () => finishHistory({
      kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
    }));
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(screen.getByLabelText("Wiederholungen")).toBeVisible();
  });

  it.each([[5, "5"], [4.25, "4,25"]])("preserves an existing RIR of %s and saves the last selection on another set", async (existingRir, displayRir) => {
    let server = structuredClone(actual);
    server.sessions[0].sets = [
      { set_id: "one", recorded_name: "Presse", reps: 8, load: { value: 40, unit: "kg" }, rir: existingRir },
      { set_id: "two", recorded_name: "Rudern" },
    ];
    let revision = 4;
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(server), revision };
    });
    props.putJson.mockImplementation(async (_path, day) => {
      server = structuredClone(day);
      return { day: structuredClone(server), revision: ++revision };
    });
    const mounted = render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    await waitForLogger();
    fireEvent.click(screen.getByRole("button", { name: /Presse.*1 von 1 Sätzen/ }));
    expect(screen.getByText(`RIR: ${displayRir}`)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "4+" }));
    fireEvent.click(screen.getByRole("button", { name: "Satz ändern" }));
    await waitFor(() => expect(server.sessions[0].sets[0].rir).toBe(existingRir));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Zurück zum Satz" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Rudern.*0 von 1 Sätzen/ }));
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "1" }));
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(server.sessions[0].sets[1].rir).toBe(3));
    expect(server.sessions[0].sets[0].rir).toBe(existingRir);
    mounted.unmount();
    window.history.replaceState({ view: "form", depth: 0 }, "");
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText("Frühere Leistungen werden geladen …")).not.toBeInTheDocument());
    fireEvent.click(await screen.findByRole("button", { name: /Rudern.*1 von 1 Sätzen/ }));
    expect(screen.getByRole("button", { name: "3" })).toHaveAttribute("aria-pressed", "true");
  });

  it("follow-up: does not remount set details or lose focus while changing compatibility", async () => {
    followUpEditor([{ set_id: "set", recorded_name: "Presse" }]);
    const input = await screen.findByLabelText("Last, Satz 1, Einheit 1");
    const details = input.closest("details");
    input.focus();
    fireEvent.change(input, { target: { value: "8" } });
    expect(screen.getByLabelText("Last, Satz 1, Einheit 1")).toBe(input);
    expect(input.closest("details")).toBe(details);
    expect(input).toHaveFocus();
  });

  it("follow-up: keeps the focused field editable during autosave and saves subsequent input", async () => {
    let resolveFirst;
    props.putJson.mockImplementationOnce((_path, day) => new Promise((resolve) => {
      resolveFirst = () => resolve({ day, revision: 5 });
    })).mockImplementationOnce(async (_path, day) => ({ day, revision: 6 }));
    render(<SessionV2Editor {...props} entryMode focus="morning" onFocusChange={vi.fn()} />);
    const sleep = await screen.findByLabelText("Schlaf (h)");
    sleep.focus();
    fireEvent.change(sleep, { target: { value: "6" } });
    fireEvent.click(saveButton("actuals"));
    expect(props.putJson).toHaveBeenCalledTimes(1);
    expect(sleep).toBeEnabled();
    expect(sleep).toHaveFocus();
    fireEvent.change(sleep, { target: { value: "6.5" } });
    await act(async () => resolveFirst());
    expect(sleep).toHaveValue(6.5);
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(props.putJson.mock.calls[1][1].observations.sleep_h).toBe(6.5);
    expect(props.putJson.mock.calls[1][2]).toEqual({ "If-Match": "5" });
  });

  it("follow-up: retains and rebases a logger draft entered during an in-flight autosave", async () => {
    let resolveFirst;
    props.putJson.mockImplementationOnce((_path, day) => new Promise((resolve) => {
      resolveFirst = () => resolve({ day, revision: 5 });
    })).mockImplementationOnce(async (_path, day) => ({ day, revision: 6 }));
    followUpEditor([{ set_id: "set", recorded_name: "Presse" }]);
    const weight = await waitForLogger();
    await waitFor(() => expect(weight).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Notiz" } });
    weight.focus();
    fireEvent.click(saveButton("actuals"));
    expect(weight).toBeEnabled();
    expect(weight).toHaveFocus();
    fireEvent.change(weight, { target: { value: "82.5" } });
    await act(async () => resolveFirst());
    expect(weight).toHaveValue(82.5);
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    expect(JSON.parse(sessionStorage.getItem(key))).toMatchObject({ revision: 5, drafts: { set: { load: 82.5 } } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(2));
    expect(props.putJson.mock.calls[1][2]).toEqual({ "If-Match": "5" });
    expect(props.putJson.mock.calls[1][1].sessions[0].sets[0].load).toEqual({ value: 82.5, unit: "kg" });
  });

  it("lays out morning and nutrition fields with multiline text and collapsed body analysis", async () => {
    const { rerender } = render(<SessionV2Editor {...props} entryMode focus="morning" onFocusChange={vi.fn()} />);
    const sleep = await screen.findByLabelText("Schlaf (h)");
    expect(sleep.closest(".form-grid")).toContainElement(screen.getByLabelText("Körpergewicht (kg)"));
    expect(screen.getByLabelText("Notizen zum Tag").tagName).toBe("TEXTAREA");
    expect(screen.getByText("Körperanalyse").parentElement).not.toHaveAttribute("open");
    rerender(<SessionV2Editor {...props} entryMode focus="food" onFocusChange={vi.fn()} />);
    const breakfast = await screen.findByLabelText("Frühstück");
    expect(breakfast.tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Protein (g)").closest(".form-grid"))
      .toContainElement(screen.getByLabelText("Kohlenhydrate (g)"));
  });

  it("shows duration and notes directly for other activities without an empty set editor", async () => {
    const stored = { ...structuredClone(actual), sessions: [{ session_id: "other", sport: "other", sets: [] }] };
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path.includes("/actuals/")
      ? { day: stored, revision: 4 } : getDay(path));
    render(<SessionV2Editor {...props} entryMode focus="other" onFocusChange={vi.fn()} />);
    expect(await screen.findByLabelText("Dauer, Einheit 1")).toBeVisible();
    expect(screen.getByLabelText("Einheitsnotiz, Einheit 1").tagName).toBe("TEXTAREA");
    expect(screen.queryByText("Alle Sätze bearbeiten")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Übung aus Bibliothek wählen" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aktivität hinzufügen" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Einheit entfernen" }).closest("details")).toBeTruthy();
  });

  it.each([
    ["legacy boolean", { creatin_taken: true }, "false", { creatin_taken: false }],
    ["modern text", { creatine_5g_taken: "no" }, "yes", { creatine_5g_taken: "yes" }],
    ["matching values", { creatin_taken: true, creatine_5g_taken: "yes" }, "false",
      { creatin_taken: false, creatine_5g_taken: "yes" }],
    ["no values", {}, "yes", { creatine_5g_taken: "yes" }],
  ])("shows one creatine control for %s and changes only its backing field", async (_label, supplements, next, expected) => {
    const stored = { ...structuredClone(actual), supplements };
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : getDay(path));
    render(<SessionV2Editor {...props} entryMode focus="food" onFocusChange={vi.fn()} />);
    const control = await screen.findByLabelText("Kreatin eingenommen");
    expect(screen.queryByLabelText("Kreatin eingenommen (Ja/Nein)")).not.toBeInTheDocument();
    fireEvent.change(control, { target: { value: next } });
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].supplements).toEqual(expected);
  });

  it("shows conflicting creatine fields separately without rewriting them", async () => {
    const supplements = { creatin_taken: false, creatine_5g_taken: "yes" };
    const stored = { ...structuredClone(actual), supplements };
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : getDay(path));
    render(<SessionV2Editor {...props} entryMode focus="food" onFocusChange={vi.fn()} />);
    expect(await screen.findByLabelText("Kreatin eingenommen (Ja/Nein)")).toHaveValue("false");
    expect(screen.getByLabelText("Kreatin eingenommen")).toHaveValue("yes");
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].supplements).toEqual(supplements);
  });

  it("keeps plan fields compact and moves secondary controls into details", async () => {
    const planned = structuredClone(plan);
    planned.sessions[0].exercises = [
      { recorded_name: "Presse", sets: [{ count: 3, reps: { min: 8, max: 10 } }] },
      { recorded_name: "Rudern", sets: [] },
    ];
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path.includes("/plans/")
      ? { day: planned, revision: 3 } : getDay(path));
    render(<SessionV2Editor {...props} planOnly onOpenEntry={vi.fn()} />);
    const goal = await screen.findByLabelText("Ziel, Einheit 1");
    const session = goal.closest("section");
    expect(within(session).getByLabelText("Priorität, Einheit 1").closest("details")).toContainElement(
      within(session).getByText("Details"));
    expect(goal.closest("label").nextElementSibling).toContainElement(
      within(session).getByLabelText("Übung 1, Einheit 1"));
    const row = within(session).getByLabelText("Anzahl, Satz 1, Übung 1, Einheit 1").closest(".session-plan-set");
    expect(Array.from(row.querySelectorAll(":scope > label"), (item) => item.textContent))
      .toEqual(["Sätze", "Wdh. von", "Wdh. bis", "kg", "RIR"]);
    expect(within(row).getByRole("button", { name: "Satz entfernen" })).toHaveClass("text-button");
    expect(within(session).getAllByRole("button", { name: "Übung entfernen" })[0]).toHaveClass("text-button");
    expect(within(session).getAllByRole("button", { name: /^Übung .* nach/ })).toHaveLength(4);
    const buttons = within(session).getAllByRole("button");
    expect(buttons.at(-1)).toHaveTextContent("Training erfassen");
    fireEvent.click(within(session).getAllByRole("button", { name: "Übung entfernen" })[1]);
    expect(within(session).queryByRole("button", { name: /^Übung .* nach/ })).not.toBeInTheDocument();
  });

  it("synchronizes a saved cycling workout with its plan revision", async () => {
    const ridePlan = { ...structuredClone(plan), sessions: [{
      session_id: "ride", sport: "cycling", exercises: [], workout_link: { workout_id: "wk" },
    }] };
    const uploaded = structuredClone(ridePlan);
    uploaded.sessions[0].workout_link = { workout_id: "wk", provider: "intervals", uid: "stable", event_id: 17 };
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: structuredClone(ridePlan), revision: 3 } : { day: structuredClone(actual), revision: 4 });
    props.postJson.mockResolvedValue({ day: uploaded, revision: 5 });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} planOnly />);
    fireEvent.click(await screen.findByRole("button", { name: "Workout an Intervals übertragen" }));
    await waitFor(() => expect(props.postJson).toHaveBeenCalledWith(
      `/v2/sessions/plans/${date}/sessions/ride/workout-sync`, { confirmed: true }, { "If-Match": "3" }));
    expect(await screen.findByText("Intervals-Ereignis und lokale Zuordnung bestätigt.")).toBeInTheDocument();
  });

  it("deletes the confirmed external event and retains the local workout", async () => {
    const ridePlan = { ...structuredClone(plan), sessions: [{
      session_id: "ride", sport: "cycling", exercises: [],
      workout_link: { workout_id: "wk", provider: "intervals", uid: "stable", event_id: 17 },
    }] };
    const removed = structuredClone(ridePlan);
    removed.sessions[0].workout_link = { workout_id: "wk" };
    props.getJson.mockImplementation(async (path) => path === "/integrations/intervals"
      ? { connected: true, athleteId: "athlete" } : path.includes("/plans/")
      ? { day: structuredClone(ridePlan), revision: 3 } : { day: structuredClone(actual), revision: 4 });
    props.postJson.mockResolvedValue({ day: removed, revision: 5 });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} planOnly />);
    fireEvent.click(await screen.findByRole("button", { name: "Intervals-Ereignis löschen" }));
    await waitFor(() => expect(props.postJson).toHaveBeenCalledWith(
      `/v2/sessions/plans/${date}/sessions/ride/workout-sync/delete`,
      { confirmed: true, athlete_id: "athlete", uid: "stable", event_id: 17 }, { "If-Match": "3" }));
    expect(await screen.findByText("Intervals-Ereignis gelöscht. Das lokale Workout bleibt erhalten.")).toBeInTheDocument();
  });

  it("sends explicit risk acknowledgements when releasing an interrupted upload", async () => {
    const ridePlan = { ...structuredClone(plan), sessions: [{
      session_id: "ride", sport: "cycling", exercises: [], workout_link: { workout_id: "wk" },
    }] };
    props.getJson.mockImplementation(async (path) => path.endsWith("/workout-sync")
      ? { operation: { state: "inflight", operation_id: "op-1", uid: "u", date, athlete_id: "athlete" } }
      : path.includes("/plans/") ? { day: structuredClone(ridePlan), revision: 3 }
        : { day: structuredClone(actual), revision: 4 });
    props.postJson.mockResolvedValue({ released: true, external_outcome: "unknown" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} planOnly />);
    fireEvent.click(await screen.findByRole("button", { name: "Übertragungsstatus prüfen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Nach Prüfung manuell freigeben" }));
    await waitFor(() => expect(props.postJson).toHaveBeenCalledWith(
      `/v2/sessions/plans/${date}/sessions/ride/workout-sync/release`,
      { confirmed: true, operation_id: "op-1", provider_inspected: true,
        prior_processes_stopped: true, acknowledge_delayed_write: true }));
    expect(await screen.findByText(/externe Ausgang bleibt unbekannt/)).toBeInTheDocument();
  });

  it("uses the recording workflow instead of a second training editor from planning", async () => {
    const onOpenEntry = vi.fn();
    render(<SessionV2Editor {...props} planOnly onOpenEntry={onOpenEntry} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Training erfassen" }))[0]);
    expect(onOpenEntry).toHaveBeenCalledWith(date, "gym", "one");
    expect(screen.queryByRole("heading", { name: "Erfasst", exact: true })).not.toBeInTheDocument();
  });

  it("opens the selected strength session directly in the set logger", async () => {
    const stored = structuredClone(actual);
    stored.sessions = [
      { session_id: "first", sport: "strength", sets: [{ set_id: "s1", recorded_name: "Kniebeuge" }] },
      { session_id: "second", sport: "strength", sets: [{ set_id: "s2", recorded_name: "Presse" }] },
    ];
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    render(<SessionV2Editor {...props} entryMode focus="gym" initialSessionId="second" onFocusChange={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "Presse" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Kniebeuge" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sätze protokollieren" })).not.toBeInTheDocument();
  });

  it("preserves and protects an unfinished logger draft when switching tabs or cancelling reload", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/actuals/") ? { day: structuredClone(stored), revision: 4 } : original(path);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    function Entry() {
      const [focus, setFocus] = React.useState("gym");
      return <SessionV2Editor {...props} entryMode focus={focus} onFocusChange={setFocus} />;
    }
    render(<Entry />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    await waitFor(() => expect(props.onDirtyChange).toHaveBeenLastCalledWith(true));
    fireEvent.click(screen.getByRole("button", { name: "Rad" }));
    fireEvent.click(screen.getByRole("button", { name: "Gym" }));
    expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
    fireEvent.click(screen.getByRole("button", { name: "Satz für Presse hinzufügen" }));
    expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
    fireEvent.click(saveButton("actuals"));
    expect(props.putJson).not.toHaveBeenCalled();
    expect(screen.getByText(/zuerst die Eingaben im Satzlogger/)).toBeInTheDocument();
    const calls = props.getJson.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
    expect(props.getJson).toHaveBeenCalledTimes(calls);
    fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Eingaben werden verworfen"));
    expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
  });

  it("removes a confirmed discarded logger draft on reload", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    expect(sessionStorage.getItem(key)).toContain('"load":45');
    fireEvent.click(saveButton("actuals"));
    fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
    await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
    await waitFor(() => expect(screen.getByLabelText("Gewicht")).toHaveValue(null));
  });

  it("keeps the logger draft when a confirmed reload cannot discard it", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("storage"); });
    fireEvent.click(saveButton("actuals"));
    fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
    await screen.findByText(/konnten nicht vollständig verworfen werden/);
    expect(screen.getByLabelText("Gewicht")).toHaveValue(45);
    expect(screen.getByText(/konnten nicht vollständig verworfen werden/)).toBeInTheDocument();
  });

  it("removes a session's stored logger draft when deleting that session", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    expect(sessionStorage.getItem(key)).not.toBeNull();
    const section = screen.getByLabelText("Geplante Einheit, Einheit 1").closest("section");
    fireEvent.click(within(section).getByRole("button", { name: "Einheit entfernen" }));
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(screen.queryByLabelText("Gewicht")).not.toBeInTheDocument();
  });

  it("clears persisted day and session drafts on confirmed reload without touching other users", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Lokal" } });
    const prefix = `metriccore:v2-draft:test-user:${date}`;
    const other = `metriccore:v2-draft:other:${date}:session:done`;
    sessionStorage.setItem(other, "keep");
    fireEvent.click(saveButton("actuals"));
    fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
    await waitFor(() => expect(screen.getByText("Erfasst neu geladen.")).toBeInTheDocument());
    expect(sessionStorage.getItem(`${prefix}:day`)).toBeNull();
    expect(sessionStorage.getItem(`${prefix}:session:done`)).toBeNull();
    expect(sessionStorage.getItem(other)).toBe("keep");
  });

  it("records gym feedback without losing other measurements or accepting invalid scores", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].reps = 8;
    stored.sessions[0].sets[0].load = { value: 40, unit: "kg", convention: "machine" };
    stored.sessions[0].measured = { vendor: { keep: true }, feels: { other: "keep" } };
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : original(path));
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    expect(await screen.findByText("Volumen aus Lastangaben: 320 kg × Wdh.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Knie (0-10)"), { target: { value: "11" } });
    fireEvent.click(saveButton("actuals"));
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Knie (0-10)"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("RPE (0-10)"), { target: { value: "7.5" } });
    fireEvent.change(screen.getByLabelText("Notizen zum Pump und zur Einheit"), { target: { value: "Gut" } });
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].measured).toEqual({
      vendor: { keep: true }, feels: { other: "keep", knee_0_10: 3 }, RPE: 7.5, pump_notes: "Gut",
    });
  });

  it("automatically saves the normal day entry with its current revision", async () => {
    render(<SessionV2Editor {...props} entryMode focus="morning" onFocusChange={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText("Schlaf (h)"), { target: { value: "6.5" } });
    fireEvent.change(screen.getByLabelText("Schlaf (h)"), { target: { value: "6" } });
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(props.putJson).toHaveBeenCalledWith(
      `/v2/sessions/actuals/${date}`,
      expect.objectContaining({ observations: expect.objectContaining({ sleep_h: 6 }) }),
      { "If-Match": "4" },
    );
    expect(await screen.findByText("Erfasst gespeichert.")).toBeInTheDocument();
  });

  it.each([
    ["a revision conflict", Object.assign(new Error("conflict"), { status: 409 })],
    ["an uncertain response", new TypeError("network")],
  ])("does not automatically retry after %s", async (_description, error) => {
    props.putJson.mockRejectedValue(error);
    render(<SessionV2Editor {...props} entryMode focus="morning" onFocusChange={vi.fn()} />);
    const sleep = await screen.findByLabelText("Schlaf (h)");
    vi.useFakeTimers();
    try {
      fireEvent.change(sleep, { target: { value: "6" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(1300); });
      expect(props.putJson).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveValue(6);
      fireEvent.change(sleep, { target: { value: "5" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(props.putJson).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveValue(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not autosave a day while a set logger draft is unfinished", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/actuals/") ? { day: structuredClone(stored), revision: 4 } : original(path);
    });
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={vi.fn()} />);
    await waitForLogger();
    const weight = await waitForLogger();
    vi.useFakeTimers();
    try {
      fireEvent.change(weight, { target: { value: "45" } });
      fireEvent.change(screen.getByLabelText("Knie (0-10)"), { target: { value: "3" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(props.putJson).not.toHaveBeenCalled();
      expect(weight).toHaveValue(45);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts multiple same-sport sessions through the normal recording tabs", async () => {
    const savedPlan = { ...structuredClone(plan), sessions: [
      { session_id: "gym1", sport: "strength", exercises: [] },
      { session_id: "gym2", sport: "strength", exercises: [] },
      { session_id: "ride1", sport: "cycling", exercises: [] },
      { session_id: "ride2", sport: "cycling", exercises: [] },
    ] };
    const emptyActual = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: savedPlan, revision: 3 } : { day: emptyActual, revision: 4 };
    });
    function Entry() {
      const [focus, setFocus] = React.useState("gym");
      return <SessionV2Editor {...props} entryMode focus={focus} onFocusChange={setFocus} />;
    }
    render(<Entry />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Training starten" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Training starten" }));
    fireEvent.click(screen.getByRole("button", { name: "Rad" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Training starten" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Training starten" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const sessions = props.putJson.mock.calls[0][1].sessions;
    expect(sessions.map((session) => session.planned_session_id)).toEqual(["gym1", "gym2", "ride1", "ride2"]);
    expect(new Set(sessions.map((session) => session.session_id)).size).toBe(4);
    expect(sessions.every((session) => session.sets.length === 0)).toBe(true);
  });

  it("discards the prior logger draft when starting another planned session", async () => {
    const savedPlan = { ...structuredClone(plan), sessions: [1, 2].map((number) => ({
      session_id: `gym${number}`, sport: "strength",
      exercises: [{ exercise_id: "press", recorded_name: "Presse", sets: [{ count: 1 }] }],
    })) };
    const emptyActual = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(savedPlan), revision: 3 }
        : { day: structuredClone(emptyActual), revision: 4 };
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<SessionV2Editor {...props} entryMode focus="gym" onFocusChange={() => {}} />);
    const buttons = await screen.findAllByRole("button", { name: "Training starten" });
    await act(async () => fireEvent.click(buttons[0]));
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    const key = Object.keys(sessionStorage).find((item) => item.includes(`test-user:${date}:session:`));
    expect(key).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Training starten" })));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("ungespeicherte Eingaben"));
    expect(sessionStorage.getItem(key)).toContain('"load":45');
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Training starten" })));
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("links a verified masterplan revision only after an explicit choice", async () => {
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.startsWith("/training/dashboard?")
      ? { plan_id: "master", masterplan_version: 7, macro_phase: { phase_id: "base", name: "Basis" } }
      : original(path));
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Aktuellen Masterplan auswählen" }));
    expect(await screen.findByText("Basis")).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Diesen Masterplan verknüpfen" }));
    fireEvent.click(saveButton("plans"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].strategy_ref).toEqual({ plan_id: "master", revision: 7, phase_id: "base" });
  });

  it("starts a saved planned session without treating prescriptions as measurements", async () => {
    const savedPlan = structuredClone(plan);
    savedPlan.sessions[0].exercises = [{
      recorded_name: "Presse", personal_exercise_id: "personal", exercise_id: "press",
      sets: [{ count: 2, type: "working", reps: { min: 8, max: 10 },
        load: { value: 40, unit: "kg", convention: "machine" } }],
    }];
    const emptyActual = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: savedPlan, revision: 3 } : { day: emptyActual, revision: 4 };
    });

    render(<SessionV2Editor {...props} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Training starten" }))[0]);
    expect(await screen.findByLabelText("Gewicht")).toHaveValue(40);
    expect(screen.getByLabelText("Wiederholungen")).toHaveValue(8);
    fireEvent.click(screen.getByText("Aktuellen Plan für diese Einheit ansehen"));
    expect(screen.getByText(/2 × working · Wdh.: 8–10 · Last: 40 kg/)).toBeInTheDocument();
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    const session = props.putJson.mock.calls[0][1].sessions[0];
    expect(session).toMatchObject({ sport: "strength", planned_session_id: "one" });
    expect(session.sets).toHaveLength(2);
    expect(session.sets[0]).toMatchObject({ recorded_name: "Presse", personal_exercise_id: "personal",
      exercise_id: "press", type: "working" });
    expect(session.sets[0]).not.toHaveProperty("reps");
    expect(session.sets[0]).not.toHaveProperty("load");
    expect(session.sets[0].set_id).not.toBe(session.sets[1].set_id);
  });

  it("reorders planned exercises without changing their identities or prescriptions", async () => {
    const savedPlan = structuredClone(plan);
    savedPlan.sessions[0].exercises = [
      { recorded_name: "Presse", personal_exercise_id: "one", sets: [{ count: 2, type: "working" }] },
      { recorded_name: "Zug", personal_exercise_id: "two", sets: [{ count: 1, type: "warm-up", tempo: "3010" }] },
    ];
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: savedPlan, revision: 3 } : original(path));
    render(<SessionV2Editor {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Übung 1.2 nach oben" }));
    fireEvent.click(saveButton("plans"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].exercises).toEqual([
      savedPlan.sessions[0].exercises[1], savedPlan.sessions[0].exercises[0],
    ]);
  });

  it("records cycling metrics through the common ride section without losing other measurements", async () => {
    const stored = { version: "DAILY_ACTUALS v2", date, sessions: [{
      session_id: "ride", sport: "cycling", sets: [],
      measured: { distance_km: 30, HF_drift_pct: 2.5, vendor: { keep: true } },
    }] };
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : original(path));
    render(<SessionV2Editor {...props} />);
    const session = (await screen.findByLabelText("Geplante Einheit, Einheit 1")).closest("section");
    const control = (label) => within(session).getByText(label).closest(".form-group").querySelector("input");
    fireEvent.change(control("NP (W)"), { target: { value: "180" } });
    fireEvent.change(control("Distanz (km)"), { target: { value: "" } });
    fireEvent.click(within(session).getByRole("button", { name: "RPE 6" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].measured).toEqual({
      NP_W: 180, distance_km: null, HF_drift_pct: 2.5, RPE: 6, vendor: { keep: true },
    });
  });

  it("previews an explicit nutrition estimate before applying it to the draft", async () => {
    const stored = structuredClone(actual);
    stored.nutrition = { breakfast_desc: "Brot", vendor: { keep: true } };
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : original(path));
    props.postJson.mockResolvedValue({ estimate: {
      totals_P_g: 30, totals_C_g: 60, totals_F_g: 10, totals_kcal: 450, estimate_source: "llm",
    } });
    render(<SessionV2Editor {...props} nutritionEstimateAvailable />);
    fireEvent.click(await screen.findByRole("button", { name: "Makros schätzen" }));
    expect(await screen.findByText(/Schätzung: 30 g Protein/)).toBeInTheDocument();
    expect(props.postJson).toHaveBeenCalledWith("/nutrition/estimate", { nutrition: {
      breakfast_desc: "Brot", lunch_desc: "", dinner_desc: "", snacks_desc: "",
    } });
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Schätzung übernehmen" }));
    fireEvent.click(saveButton("actuals"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].nutrition).toMatchObject({
      breakfast_desc: "Brot", vendor: { keep: true }, totals_P_g: 30, estimate_source: "llm",
    });
  });

  it("does not overwrite incompatible nutrition and discards a stale estimate after editing", async () => {
    const stored = structuredClone(actual);
    stored.nutrition = { breakfast_desc: "Brot", totals_P_g: "unknown" };
    const original = props.getJson.getMockImplementation();
    props.getJson.mockImplementation(async (path) => path.includes("/actuals/")
      ? { day: structuredClone(stored), revision: 4 } : original(path));
    props.postJson.mockResolvedValue({ estimate: {
      totals_P_g: 30, totals_C_g: 60, totals_F_g: 10, totals_kcal: 450,
    } });
    const { unmount } = render(<SessionV2Editor {...props} nutritionEstimateAvailable />);
    fireEvent.click(await screen.findByRole("button", { name: "Makros schätzen" }));
    expect(screen.getByText(/Nährwerte haben ein unbekanntes Format/)).toBeInTheDocument();
    expect(props.postJson).not.toHaveBeenCalled();
    unmount();

    delete stored.nutrition.totals_P_g;
    render(<SessionV2Editor {...props} nutritionEstimateAvailable />);
    fireEvent.click(await screen.findByRole("button", { name: "Makros schätzen" }));
    expect(await screen.findByRole("button", { name: "Schätzung übernehmen" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Frühstück"), { target: { value: "Anderes Brot" } });
    expect(screen.queryByRole("button", { name: "Schätzung übernehmen" })).not.toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it.each([["machine", 42], ["per-side", null], [undefined, null]])(
    "only suggests a historical load with a matching convention (%s)", async (convention, expectedLoad) => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0] = {
      set_id: "set", recorded_name: "Presse", personal_exercise_id: "personal",
      exercise_id: "press", load: { value: null, unit: "kg", convention: "machine" },
    };
    const past = { version: "DAILY_ACTUALS v2", date: "2026-03-01", sessions: [{
      session_id: "past", sport: "strength", sets: [{
        set_id: "past-set", recorded_name: "Alter Name", personal_exercise_id: "personal",
        exercise_id: "press", reps: 8, load: { value: 42, unit: "kg", convention },
      }],
    }] };
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [{ date: past.date, source: "v2", legacy_id: null, revision: 1, data: past }],
        pagination: { offset: 0, limit: 100, total: 1, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    await waitFor(() => expect(screen.getByLabelText("Wiederholungen")).toHaveValue(8));
    await waitForLogger();
    expect(screen.getByLabelText("Gewicht")).toHaveValue(expectedLoad);
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it("suggests the linked v2 prescription and reuses the previous set's load without a convention", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const planned = structuredClone(plan);
    planned.sessions[0].exercises = [{
      exercise_id: "squat", recorded_name: "Kniebeuge", sets: [
        { type: "working", count: 1, reps: { min: 6, max: 8 }, load: { value: 80, unit: "kg" },
          rir: 2, tempo: "3110", rest_seconds: 150 },
        { type: "working", count: 1, reps: { min: 6, max: 8 }, load: { value: 90, unit: "kg" },
          rir: 2, tempo: "3110", rest_seconds: 150 },
      ],
    }];
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [1, 2].map((number) => ({
      set_id: `set-${number}`, exercise_id: "squat", recorded_name: "Kniebeuge", type: "working",
    }));
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(planned), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    props.putJson.mockImplementation(async (_path, day) => ({ day, revision: 5 }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    await waitFor(() => expect(screen.getByLabelText("Gewicht")).toHaveValue(80));
    expect(screen.getByLabelText("Wiederholungen")).toHaveValue(6);
    expect(screen.getByRole("button", { name: "2" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Satz fertig" })).toBeEnabled();
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Tempo: 3-1-1-0/)).toBeInTheDocument();
    expect(within(dialog).getByText("150 s")).toBeInTheDocument();
    expect(within(dialog).getByText("6-8")).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].sets[0]).toMatchObject({
      reps: 6, load: { value: 80, unit: "kg" }, rir: 2,
    });
    expect(await within(dialog).findByRole("heading", { name: "Satzpause" })).toBeInTheDocument();
    expect(within(dialog).getByText(/80 kg/)).toHaveTextContent("6 Wdh.");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Weiter" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Weiter" }));
    expect(await within(dialog).findByLabelText("Gewicht")).toHaveValue(80);
  });

  it.each([true, false])("shows the linked plan tempo when the actual tempo is empty (IDs: %s)", async (withId) => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const planned = structuredClone(plan);
    const identity = withId ? { exercise_id: "squat" } : {};
    planned.sessions[0].exercises = [{ ...identity, recorded_name: "Kniebeuge", sets: [
      { type: "working", count: 1, tempo: "Tempo 3-0-1 kontrolliert" },
    ] }];
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [{ ...identity, set_id: "set", recorded_name: "Kniebeuge", type: "working", tempo: "" }];
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(planned), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.click(await screen.findByRole("button", { name: "Satz beginnen" }));
    expect(await within(await screen.findByRole("dialog")).findByText(/Tempo: 3-0-1-0/)).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
    expect(stored.sessions[0].sets[0].tempo).toBe("");
  });

  it("edits in the active set, extends the rest, undoes and completes the session", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const planned = structuredClone(plan);
    planned.sessions[0].exercises = [{ exercise_id: "squat", sets: [
      { type: "working", count: 2, reps: { min: 6, max: 8 }, load: { value: 80, unit: "kg" }, rest_seconds: 150 },
    ] }];
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [1, 2].map((number) => ({
      set_id: `set-${number}`, exercise_id: "squat", recorded_name: "Kniebeuge", type: "working",
    }));
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(planned), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let revision = 4;
    props.putJson.mockImplementation(async (_path, day) => ({ day, revision: ++revision }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.click(await screen.findByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(await within(dialog).findByLabelText("Gewicht"), { target: { value: "82" } });
    fireEvent.change(within(dialog).getByLabelText("Wiederholungen"), { target: { value: "7" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "3" }));
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
    expect(await within(dialog).findByRole("heading", { name: "Satzpause" })).toBeInTheDocument();
    expect(within(dialog).getByRole("timer")).toHaveTextContent("2:30");
    fireEvent.click(within(dialog).getByRole("button", { name: "+30 s" }));
    expect(within(dialog).getByRole("timer")).toHaveTextContent("3:00");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Rückgängig" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Rückgängig" }));
    expect(await within(dialog).findByLabelText("Gewicht")).toHaveValue(82);
    expect(within(dialog).getByLabelText("Wiederholungen")).toHaveValue(7);
    expect(within(dialog).getByRole("button", { name: "3" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Satz fertig" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Weiter" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Weiter" }));
    expect(await within(dialog).findByLabelText("Gewicht")).toHaveValue(82);
    fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
    expect(await within(dialog).findByRole("heading", { name: "Einheit abgeschlossen" })).toBeInTheDocument();
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(4));
  });

  it("restores a locally started session and its unfinished input after reload", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const savedPlan = structuredClone(plan);
    savedPlan.sessions[0].exercises = [{ exercise_id: "press", recorded_name: "Presse",
      sets: [{ count: 1, type: "working", reps: { min: 8, max: 10 }, load: { value: 40, unit: "kg" } }] }];
    const emptyActual = { version: "DAILY_ACTUALS v2", date, sessions: [] };
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(savedPlan), revision: 3 }
        : { day: structuredClone(emptyActual), revision: 4 };
    });
    const mounted = render(<SessionV2Editor {...props} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Training starten" }))[0]);
    fireEvent.change(await waitForLogger(), { target: { value: "43" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "9" } });
    const sessionKey = Object.keys(sessionStorage).find((key) => key.includes(`test-user:${date}:session:`));
    expect(JSON.parse(sessionStorage.getItem(sessionKey)).revision).toBe(4);
    expect(props.putJson).not.toHaveBeenCalled();
    mounted.unmount();
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByText("Lokaler Trainingsentwurf wiederhergestellt.")).toBeInTheDocument();
    await waitForLogger();
    expect(await screen.findByLabelText("Gewicht")).toHaveValue(43);
    expect(screen.getByLabelText("Wiederholungen")).toHaveValue(9);
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it.each([3, undefined])("protects a set draft with a different or missing revision (%s)", async (revision) => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    const raw = JSON.stringify({ revision, drafts: { set: { reps: 8, load: 45 } } });
    sessionStorage.setItem(key, raw);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByText(/lokale Satzentwurf passt nicht zur aktuellen Serverrevision/)).toBeInTheDocument();
    expect(screen.getByLabelText("Lokaler Satzentwurf").value).toContain('"load": 45');
    expect(screen.queryByLabelText("Gewicht")).not.toBeInTheDocument();
    expect(sessionStorage.getItem(key)).toBe(raw);
    expect(props.putJson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Lokalen Satzentwurf verwerfen" }));
    expect(await screen.findByLabelText("Gewicht")).toHaveValue(null);
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("writes subsequent set drafts against the confirmed revision", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    let server = structuredClone(actual);
    server.sessions[0].sets = [1, 2].map((number) => ({
      set_id: `set-${number}`, recorded_name: "Presse",
    }));
    let revision = 4;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(server), revision };
    });
    props.putJson.mockImplementation(async (_path, day) => {
      server = structuredClone(day);
      revision++;
      return { day: server, revision };
    });
    const mounted = render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    const dialog = await screen.findByRole("dialog");
    const next = await within(dialog).findByRole("button", { name: "Weiter" });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    fireEvent.change(await within(dialog).findByLabelText("Gewicht"), { target: { value: "47" } });
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    expect(JSON.parse(sessionStorage.getItem(key)).revision).toBe(5);
    mounted.unmount();
    window.history.replaceState({ view: "form", depth: 0 }, "");
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    expect(await screen.findByLabelText("Gewicht")).toHaveValue(47);
  });

  it("does not discard a set draft while its save is pending", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = null;
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let rejectSave;
    props.putJson.mockImplementation(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    expect(rejectSave).toBeTypeOf("function");
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    expect(sessionStorage.getItem(key)).toContain('"load":45');
    const section = screen.getByLabelText("Geplante Einheit, Einheit 1").closest("section");
    const remove = within(section).getByRole("button", { name: "Einheit entfernen" });
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => rejectSave(Object.assign(new Error("rejected"), { status: 400 })));
    expect(sessionStorage.getItem(key)).toContain('"load":45');
    expect((await screen.findAllByText(/Nicht gespeichert: rejected/)).length).toBeGreaterThan(0);
  });

  it("does not discard a set draft when a conflicting day prevents session deletion", async () => {
    const day = structuredClone(actual);
    day.sessions[0].notes = "Älterer Entwurf";
    sessionStorage.setItem(`metriccore:v2-draft:test-user:${date}:day`, JSON.stringify({ revision: 3, day }));
    const key = `metriccore:v2-draft:test-user:${date}:session:done`;
    const raw = JSON.stringify({ revision: 4, drafts: { set: { load: 45 } } });
    sessionStorage.setItem(key, raw);
    render(<SessionV2Editor {...props} />);
    await screen.findByText(/passt nicht zur aktuellen Serverrevision/);
    const section = screen.getByLabelText("Geplante Einheit, Einheit 1").closest("section");
    expect(within(section).getByRole("button", { name: "Einheit entfernen" })).toBeDisabled();
    fireEvent.click(within(section).getByRole("button", { name: "Einheit entfernen" }));
    expect(sessionStorage.getItem(key)).toBe(raw);
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it("preserves a conflicting or corrupted local day without overwriting it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const key = `metriccore:v2-draft:test-user:${date}:day`;
    const localDay = structuredClone(actual);
    localDay.sessions[0].notes = "Lokale Notiz";
    const raw = JSON.stringify({ revision: 3, day: localDay });
    sessionStorage.setItem(key, raw);
    const mounted = render(<SessionV2Editor {...props} />);
    expect(await screen.findByText(/passt nicht zur aktuellen Serverrevision/)).toBeInTheDocument();
    expect(screen.getByLabelText("Lokaler Trainingsentwurf").value).toContain("Lokale Notiz");
    fireEvent.change(screen.getByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Anderer Wert" } });
    expect(sessionStorage.getItem(key)).toBe(raw);
    expect(props.putJson).not.toHaveBeenCalled();
    mounted.unmount();
    sessionStorage.setItem(key, "{invalid");
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByText(/konnte nicht gelesen werden/)).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("konnte nicht gelesen werden"), expect.any(SyntaxError));
    expect(screen.getByLabelText("Lokaler Trainingsentwurf").value).toContain("{invalid");
    fireEvent.change(screen.getByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Anderer Wert" } });
    expect(sessionStorage.getItem(key)).toBe("{invalid");
  });

  it("retains inputs and does not report completion when the final save fails", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = { value: null, unit: "kg" };
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let rejectSave;
    props.putJson.mockImplementation(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.click(await screen.findByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(await within(dialog).findByLabelText("Gewicht"), { target: { value: "45" } });
    fireEvent.change(within(dialog).getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
    expect(await within(dialog).findByText("Speichern läuft …")).toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "Einheit abgeschlossen" })).not.toBeInTheDocument();
    await act(async () => rejectSave(new TypeError("network")));
    expect(await within(dialog).findByText(/Speicherstand unklar/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "Einheit abgeschlossen" })).not.toBeInTheDocument();
    expect(sessionStorage.getItem(`metriccore:v2-draft:test-user:${date}:session:done`)).toContain('"load":45');
    expect(sessionStorage.getItem(`metriccore:v2-draft:test-user:${date}:day`)).toContain('"reps":8');
  });

  it("shows final completion only after the last save is confirmed", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0].load = { value: null, unit: "kg" };
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let confirmSave;
    props.putJson.mockImplementation((_path, day) => new Promise((resolve) => {
      confirmSave = () => resolve({ day, revision: 5 });
    }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
    expect(await within(dialog).findByText("Speichern läuft …")).toBeInTheDocument();
    expect(within(dialog).queryByRole("heading", { name: "Einheit abgeschlossen" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Fertig" })).not.toBeInTheDocument();
    await act(async () => confirmSave());
    expect(await within(dialog).findByRole("heading", { name: "Einheit abgeschlossen" })).toBeInTheDocument();
  });

  it("keeps undo pending in the rest view when saving the undo fails", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [1, 2].map((number) => ({
      set_id: `set-${number}`, exercise_id: "press", recorded_name: "Presse",
    }));
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let rejectUndo;
    props.putJson.mockImplementationOnce(async (_path, day) => ({ day, revision: 5 }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectUndo = reject; }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
    expect(await within(dialog).findByRole("heading", { name: "Satzpause" })).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Rückgängig" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(2));
    expect(within(dialog).getByRole("heading", { name: "Satzpause" })).toBeInTheDocument();
    await act(async () => rejectUndo(new TypeError("network")));
    expect(await within(dialog).findByText(/Speicherstand unklar/)).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Satzpause" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Weiter" })).toBeDisabled();
    expect(sessionStorage.getItem(`metriccore:v2-draft:test-user:${date}:session:done`)).toContain('"load":45');
  });

  it("retries a rejected undo without applying it a second time", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [1, 2].map((number) => ({
      set_id: `set-${number}`, exercise_id: "press", recorded_name: "Presse",
    }));
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    props.putJson.mockImplementationOnce(async (_path, day) => ({ day, revision: 5 }))
      .mockRejectedValueOnce(Object.assign(new Error("rejected"), { status: 400 }))
      .mockImplementationOnce(async (_path, day) => ({ day, revision: 6 }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    fireEvent.change(await waitForLogger(), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Rückgängig" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Rückgängig" }));
    expect(await within(dialog).findByText(/Nicht gespeichert: rejected/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Rückgängig" }));
    expect(await within(dialog).findByLabelText("Gewicht")).toHaveValue(45);
    expect(props.putJson).toHaveBeenCalledTimes(3);
    expect(props.putJson.mock.calls[2][1].sessions[0].sets[0]).toEqual(stored.sessions[0].sets[0]);
  });

  it("finds the previous load by identity across other sets and recorded names", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets = [
      { set_id: "one", exercise_id: "squat", recorded_name: "Kniebeuge", reps: 8, load: { value: 80, unit: "kg" } },
      { set_id: "two", exercise_id: "press", recorded_name: "Presse", reps: 8, load: { value: 40, unit: "kg" } },
      { set_id: "three", exercise_id: "squat", recorded_name: "Kniebeuge umbenannt" },
    ];
    props.getJson.mockImplementation(async (path) => {
      if (path.startsWith("/v2/sessions/timeline?")) return {
        kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
      };
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    expect(await screen.findByLabelText("Gewicht")).toHaveValue(80);
  });

  it("uses the shared set logger for v2 and restores the original values on undo", async () => {
    const stored = structuredClone(actual);
    stored.sessions[0].sets[0] = {
      set_id: "set", recorded_name: "Presse", type: "working",
      load: { value: null, unit: "kg", convention: "machine", label: "Stack" },
    };
    stored.sessions.push({ session_id: "ride", sport: "cycling", sets: [], measured: { watts: 180 } });
    props.getJson.mockImplementation(async (path) => {
      if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
      return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
        : { day: structuredClone(stored), revision: 4 };
    });
    let revision = 4;
    props.putJson.mockImplementation(async (_path, day) => ({ day, revision: ++revision }));
    render(<SessionV2Editor {...props} />);
    await waitForLogger();
    expect(await screen.findByRole("button", { name: "Satz beginnen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Gewicht")).toHaveValue(null);
    expect(screen.getByLabelText("Wiederholungen")).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Satz fertig" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][2]).toEqual({ "If-Match": "4" });
    expect(props.putJson.mock.calls[0][1].sessions).toMatchObject([
      { session_id: "done", sets: [{ set_id: "set", type: "working", reps: 8,
        load: { value: 45, unit: "kg", convention: "machine", label: "Stack" } }] },
      { session_id: "ride", measured: { watts: 180 } },
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" }));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(2));
    expect(props.putJson.mock.calls[1][2]).toEqual({ "If-Match": "5" });
    expect(props.putJson.mock.calls[1][1].sessions[0].sets[0]).toEqual(stored.sessions[0].sets[0]);
  });

  it("does not interpret a non-kg load as kilograms", async () => {
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByText(/Satzlogger benötigt Übungsnamen und Lasten in kg/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Satz beginnen" })).not.toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it("records a v2 set only after active guidance is explicitly completed", async () => {
    window.history.replaceState({ view: "form", depth: 0 }, "");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      const stored = structuredClone(actual);
      stored.sessions[0].sets[0].load = { value: null, unit: "kg" };
      props.getJson.mockImplementation(async (path) => {
        if (path === "/exercises") return { catalog: { exercises: [] }, personal: [] };
        return path.includes("/plans/") ? { day: structuredClone(plan), revision: 3 }
          : { day: structuredClone(stored), revision: 4 };
      });
      render(<SessionV2Editor {...props} />);
      await waitForLogger();
      fireEvent.change(await waitForLogger(), { target: { value: "30" } });
      fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "9" } });
      fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
      const dialog = await screen.findByRole("dialog");
      expect(props.putJson).not.toHaveBeenCalled();
      fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
      await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
      expect(props.putJson.mock.calls[0][1].sessions[0].sets[0]).toMatchObject({
        set_id: "set", reps: 9, load: { value: 30, unit: "kg" },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("blocks another save after an uncertain v2 write until the day is reloaded", async () => {
    props.putJson.mockRejectedValueOnce(new TypeError("network"));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Entwurf" } });
    fireEvent.click(saveButton("actuals"));
    expect(await screen.findByText(/Speicherstand unklar/)).toBeInTheDocument();
    expect(saveButton("actuals")).toBeDisabled();
    expect(props.putJson).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft and blocks retries when the server omits saved data", async () => {
    props.putJson.mockImplementation(async (_path, day) => ({ day: { ...day, observations: {} }, revision: 5 }));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Einheitsnotiz, Einheit 1"), { target: { value: "Entwurf" } });
    fireEvent.click(saveButton("actuals"));
    expect(await screen.findByText(/Speicherstand unklar/)).toBeInTheDocument();
    expect(screen.getByLabelText("Einheitsnotiz, Einheit 1")).toHaveValue("Entwurf");
    expect(screen.getByLabelText("Schlaf (h)")).toHaveValue(7);
    expect(saveButton("actuals")).toBeDisabled();
  });

  it("preserves multiple sessions and day-level data while saving with the expected revision", async () => {
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Ziel, Einheit 1"), { target: { value: "Technik" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(saveButton("plans"));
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
    fireEvent.change(await screen.findByLabelText("Geplante Einheit, Einheit 1"), { target: { value: "two" } });
    const actualSection = screen.getByRole("heading", { name: "Trainingseinträge", level: 2 }).closest("section");
    fireEvent.click(within(actualSection).getByRole("button", { name: "Speichern" }));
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
    fireEvent.change(screen.getByLabelText("Schlaf (h)"), { target: { value: "0" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Energie" })).getByRole("button", { name: "fit" }));
    fireEvent.click(screen.getByText("Ernährung"));
    fireEvent.change(screen.getByLabelText("Protein (g)"), { target: { value: "" } });
    fireEvent.click(saveButton("actuals"));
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
    fireEvent.change(screen.getByLabelText("Schlaf (h)"), { target: { value: "25" } });
    fireEvent.click(saveButton("actuals"));
    expect(screen.getByText("Ungültiger Wert: Schlaf (h).")).toBeInTheDocument();
    expect(props.putJson).not.toHaveBeenCalled();
  });

  it("edits and removes prescriptions without inventing unknown values", async () => {
    const getDay = props.getJson;
    props.getJson = vi.fn(async (path) => path === "/exercises"
      ? { catalog: { exercises: [] }, personal: [] } : getDay(path));
    render(<SessionV2Editor {...props} />);
    await screen.findByLabelText("Ziel, Einheit 1");
    const firstPlan = screen.getByLabelText("Ziel, Einheit 1").closest("section");
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Übung hinzufügen" }));
    fireEvent.change(within(firstPlan).getByLabelText("Weitere Übung"), { target: { value: "Presse" } });
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Hinzufügen" }));
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Satzvorgabe hinzufügen" }));
    fireEvent.change(within(firstPlan).getByLabelText("Wiederholungen mindestens, Satz 1, Übung 1, Einheit 1"), { target: { value: "8" } });
    fireEvent.change(within(firstPlan).getByLabelText("Lastkonvention, Satz 1, Übung 1, Training 1"), { target: { value: "machine" } });
    fireEvent.change(within(firstPlan).getByLabelText("RIR, Satz 1, Übung 1, Einheit 1"), { target: { value: "2" } });
    const tempo = within(firstPlan).getByLabelText("Tempo, Satz 1, Übung 1, Einheit 1");
    expect(within(firstPlan).getByText("Ablassen, Halten, Heben, Halten, z. B. 3010")).toBeInTheDocument();
    fireEvent.change(tempo, { target: { value: "kontrolliert" } });
    expect(tempo).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(saveButton("plans"));
    await waitFor(() => expect(props.putJson).toHaveBeenCalledTimes(1));
    expect(props.putJson.mock.calls[0][1].sessions[0].exercises[0]).toEqual({
      recorded_name: "Presse",
      sets: [{ type: null, count: 1, reps: { min: 8, max: null }, load: { convention: "machine" }, rir: 2, tempo: "kontrolliert" }],
    });
    fireEvent.click(within(firstPlan).getByRole("button", { name: "Satz entfernen" }));
    expect(within(firstPlan).queryByLabelText("RIR, Satz 1, Übung 1, Einheit 1")).not.toBeInTheDocument();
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
    fireEvent.click(saveButton("actuals"));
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
    fireEvent.change(await screen.findByLabelText("Wiederholungen, Satz 1, Einheit 1"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Satz abgeschlossen · Pause starten" }));
    fireEvent.click(screen.getByRole("button", { name: "Bewegung für Latzug neutral ansehen" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("heading", { name: "Latzug neutral" })).toBeInTheDocument();
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Wiederholungen, Satz 1, Einheit 1")).toHaveValue(8);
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
    expect(await screen.findByText(/keine passende Bewegungsansicht/)).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reports malformed nested session data instead of rendering it as a valid day", async () => {
    props.getJson.mockImplementation(async (path) => path.includes("/plans/")
      ? { day: { ...structuredClone(plan), sessions: [{ session_id: "bad", sport: "strength" }] }, revision: 3 }
      : { day: structuredClone(actual), revision: 4 });
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Ungültige Antwort vom Server");
    expect(await screen.findByLabelText("Geplante Einheit, Einheit 1")).toBeInTheDocument();
  });

  it("retains the draft on conflict and does not submit twice", async () => {
    let reject;
    props.putJson.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Ziel, Einheit 1"), { target: { value: "Entwurf" } });
    const save = saveButton("plans");
    fireEvent.click(save);
    fireEvent.click(save);
    expect(props.putJson).toHaveBeenCalledTimes(1);
    reject(Object.assign(new Error("conflict"), { status: 409 }));
    expect(await screen.findByText(/Eingaben sind erhalten/)).toHaveAttribute("role", "alert");
    expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Entwurf");
    expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it("only discards a conflicted draft after confirmation and preserves the other draft", async () => {
    props.putJson.mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      render(<SessionV2Editor {...props} />);
      fireEvent.change(await screen.findByLabelText("Ziel, Einheit 1"), { target: { value: "Planentwurf" } });
      fireEvent.change(await screen.findByLabelText("Geplante Einheit, Einheit 1"), { target: { value: "two" } });
      fireEvent.click(saveButton("plans"));
      const reload = await screen.findByRole("button", { name: "Plan neu laden" });
      fireEvent.click(reload);
      expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Planentwurf");
      fireEvent.click(reload);
      await waitFor(() => expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Kraft"));
      expect(screen.getByLabelText("Geplante Einheit, Einheit 1")).toHaveValue("two");
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    } finally {
      confirm.mockRestore();
    }
  });

  it("renders a successful response without waiting for the other request", async () => {
    props.getJson.mockImplementation((path) => path.includes("/plans/")
      ? new Promise(() => {}) : Promise.resolve({ day: structuredClone(actual), revision: 4 }));
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByLabelText("Geplante Einheit, Einheit 1")).toHaveValue("one");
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
    fireEvent.change(await screen.findByLabelText("Geplante Einheit, Einheit 1"), { target: { value: "" } });
    fireEvent.click(saveButton("actuals"));
    resolvePlan({ day: structuredClone(plan), revision: 3 });
    expect(await screen.findByLabelText("Ziel, Einheit 1")).toHaveValue("Kraft");
    resolveSave();
    await screen.findByText("Erfasst gespeichert.");
    expect(screen.getByLabelText("Ziel, Einheit 1")).toHaveValue("Kraft");
  });

  it("shows a legacy conflict without preventing independent actual editing", async () => {
    props.getJson.mockImplementation(async (path) => {
      if (path.includes("/plans/")) throw Object.assign(new Error("Legacy-Tag vorhanden"), { status: 409 });
      return { day: structuredClone(actual), revision: 4 };
    });
    render(<SessionV2Editor {...props} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Legacy-Tag vorhanden");
    expect(await screen.findByLabelText("Geplante Einheit, Einheit 1")).toHaveValue("one");
    const planSection = screen.getByRole("heading", { name: "Training", level: 2 }).closest("section");
    expect(within(planSection).queryByRole("button", { name: "Speichern" })).not.toBeInTheDocument();
    expect(saveButton("actuals")).toBeEnabled();
  });

  it("shows affected links before explicitly confirming a revision-checked move", async () => {
    const destination = "2026-03-03";
    const affectedLinks = [{
      session_id: "one", from: date, to: destination,
      workout_link: { workout_id: "workout-secret-id", uid: "uid-secret", provider: "intervals", event_id: 7 },
      scheduled_event: { date, workout_id: "workout-secret-id", event_id: 7 },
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
    const event = await screen.findByText(/Gespeichertes Ereignis: 2\. März/);
    expect(screen.getByText(/Verknüpfte Einheit: 2\. März/)).toBeInTheDocument();
    expect(event.closest("article")).not.toHaveTextContent(/workout-secret-id|uid-secret|done|2026-03-0|Ereignis: 7/i);
    expect(screen.getByText(/nicht live geprüft/)).toBeInTheDocument();
    expect(props.postJson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Verschieben bestätigen" }));
    await screen.findByText(/Plan nach 3\. März verschoben/);
    expect(props.postJson).toHaveBeenNthCalledWith(2, `/v2/sessions/plans/${date}/move`, {
      destination, targetRevision: 0, swap: false, affectedLinks,
    }, { "If-Match": "3" });
    expect(screen.getByLabelText("Geplante Einheit, Einheit 1")).toHaveValue("one");
  });

  it("does not preview a move while either day has unsaved edits", async () => {
    render(<SessionV2Editor {...props} />);
    fireEvent.change(await screen.findByLabelText("Geplante Einheit, Einheit 1"), { target: { value: "two" } });
    fireEvent.change(await screen.findByLabelText("Zieldatum"), { target: { value: "2026-03-03" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    expect(screen.getByText(/Speichere zuerst alle Änderungen/)).toHaveAttribute("role", "alert");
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
    expect(await screen.findByText(/Verschieben nicht bestätigt.*Lade den Plan neu/)).toHaveAttribute("role", "alert");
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
      fireEvent.change(await screen.findByLabelText("Geplante Einheit, Einheit 1"), { target: { value: "two" } });
      const session = screen.getByLabelText("Ziel, Einheit 1").closest("section");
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
      expect(screen.getByLabelText("Geplante Einheit, Einheit 1")).toHaveValue("two");
      expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    } finally {
      confirm.mockRestore();
    }
  });

  it("tracks unsaved workout-reference edits and prevents moving until they are cleared", async () => {
    render(<SessionV2Editor {...props} />);
    const session = (await screen.findByLabelText("Ziel, Einheit 1")).closest("section");
    fireEvent.click(within(session).getByText("Workout-Verknüpfung bearbeiten"));
    const input = within(session).getByLabelText("Workout-ID");
    fireEvent.change(input, { target: { value: "draft" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(screen.getByLabelText("Zieldatum"), { target: { value: "2026-03-03" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswirkungen prüfen" }));
    expect(screen.getByText(/Speichere zuerst alle Änderungen/)).toHaveAttribute("role", "alert");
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
    const session = (await screen.findByLabelText("Geplante Einheit, Einheit 1")).closest("section");
    fireEvent.change(within(session).getByLabelText("Weitere Übung"), { target: { value: "neutral" } });
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(await within(session).findByRole("button", { name: /Latzug neutral/ }));
    fireEvent.click(within(session).getByRole("button", { name: "Hinzufügen" }));
    expect(within(session).getByLabelText("Übung, Satz 2, Einheit 1")).toHaveValue("Latzug neutral");
    fireEvent.click(within(session).getAllByRole("button", { name: "Satz abgeschlossen · Pause starten" })[1]);
    expect(within(session).getByRole("timer")).toHaveTextContent("Pause 0:00");
    fireEvent.click(within(session).getAllByRole("button", { name: "Weiterer Satz dieser Übung" })[1]);
    fireEvent.click(saveButton("actuals"));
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
      const session = (await screen.findByLabelText("Geplante Einheit, Einheit 1")).closest("section");
      fireEvent.change(within(session).getByLabelText("Weitere Übung"), { target: { value: "Entwurf" } });
      fireEvent.click(saveButton("actuals"));
      expect(props.putJson).not.toHaveBeenCalled();
      expect(await screen.findByText(/zuerst die Eingaben im Satzlogger/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Erfasst neu laden" }));
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Eingaben werden verworfen"));
      expect(within(session).getByLabelText("Weitere Übung")).toHaveValue("Entwurf");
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
      const session = (await screen.findByLabelText("Geplante Einheit, Einheit 1")).closest("section");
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
      const session = (await screen.findByLabelText("Ziel, Einheit 1")).closest("section");
      fireEvent.click(within(session).getByText("Workout-Verknüpfung bearbeiten"));
      fireEvent.change(within(session).getByLabelText("Workout-ID"), { target: { value: "workout" } });
      fireEvent.click(within(session).getByRole("button", { name: "Referenz speichern" }));
      expect(await screen.findByText(/Referenz nicht bestätigt.*Lade den Plan neu/)).toHaveAttribute("role", "alert");
      expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: "Plan neu laden" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Auswirkungen prüfen" })).toBeEnabled());
    } finally {
      confirm.mockRestore();
    }
  });
});

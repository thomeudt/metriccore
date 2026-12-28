import React, { useEffect, useState } from "react";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import SetLogger from "./SetLogger.jsx";
import { useViewHistory } from "../hooks/useViewHistory.js";
import { initializeActualsFromPlan } from "../utils.js";

const open = (exercise, planned_load = "") => ({ exercise, planned_reps: "8-10", planned_load, reps: "", load: "", RIR: "", tempo: "" });
const history = [{ id: 1, date: "2026-12-18", data: { date: "2026-12-18", gym: { sets: [{ exercise: "Rudern", reps: 12, load: 54, RIR: 2 }] } } }];
let current;
const record = (gym) => { current = gym; };

function Harness({ sets, onState, onBack, restSince, onRestStart, getJson, postJson, putJson, continuous = false }) {
  const [gym, setGym] = useState({ done: false, sets });
  useEffect(() => onState(gym), [gym, onState]);
  useViewHistory("form", onBack ?? (() => {}));
  return (
    <div className="App"><SetLogger
      gym={gym}
      date="2026-12-24"
      history={history}
      onNestedChange={([, field], value) => setGym((g) => ({ ...g, [field]: value }))}
      onActualsChange={(_, __, patch, i) => setGym((g) => ({ ...g, sets: g.sets.map((s, k) => (k === i ? { ...s, ...patch } : s)) }))}
      restSince={restSince}
      onRestStart={onRestStart}
      getJson={getJson}
      postJson={postJson}
      putJson={putJson}
      continuous={continuous}
      onSetSaved={() => Promise.resolve(true)}
    /></div>
  );
}

it.each([
  ["one exercise", ["A", "A", "A"], [3]],
  ["four exercises and eleven sets", ["A", "A", "A", "B", "B", "B", "C", "C", "C", "D", "D"], [3, 3, 3, 2]],
  ["thirty sets", Array(30).fill("A"), [30]],
  ["superset", ["A", "B", "A", "B"], [1, 1, 1, 1]],
  ["repeated exercise", ["A", "A", "B", "A", "A"], [2, 1, 2]],
])("groups progress in order for %s", (_, names, sizes) => {
  const sets = names.map((name, i) => ({ ...open(name), set_id: `set-${i}` }));
  const { container } = render(<Harness onState={record} sets={sets} />);
  const groups = [...container.querySelectorAll(".logger-progress-group")];
  expect(groups.map((item) => item.querySelectorAll("i").length)).toEqual(sizes);
  expect(groups[0]).toHaveClass("is-current");
  expect(groups[0]).toHaveAccessibleName(`Übung 1 von ${sizes.length}, A, 0 von ${sizes[0]} Sätzen erledigt, aktuelle Übung`);
  expect(screen.getByText(`Übung 1 von ${sizes.length}`)).toBeInTheDocument();
  expect(current.sets.map((set) => set.set_id)).toEqual(sets.map((set) => set.set_id));
});

it("marks the selected occurrence of a repeated exercise and keeps long names intact", () => {
  const longName = "Sehr langer erfundener Übungsname für die Darstellung";
  render(<Harness onState={record} sets={[open(longName), open("B"), open(longName)]} />);
  const list = screen.getByRole("list");
  const buttons = within(list).getAllByRole("button", { name: new RegExp(longName) });
  fireEvent.click(buttons[1]);
  expect(buttons[0]).not.toHaveAttribute("aria-current");
  expect(buttons[1]).toHaveAttribute("aria-current", "step");
  expect(screen.getByText("Übung 3 von 3")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: `Übung 3 von 3, ${longName}, 0 von 1 Sätzen erledigt, aktuelle Übung` })).toBeInTheDocument();
  expect(current.sets.map((set) => set.exercise)).toEqual([longName, "B", longName]);
});

it("does not mark a current exercise after every set is finished", () => {
  const { container } = render(<Harness onState={record} sets={[
    { ...open("A"), reps: 8, load: 40 }, { ...open("B"), reps: 10, load: 50 },
  ]} />);
  expect(container.querySelector(".logger-progress-group.is-current")).not.toBeInTheDocument();
  expect(container.querySelector("[aria-current]")).not.toBeInTheDocument();
  expect(container.querySelectorAll(".logger-list .is-complete")).toHaveLength(2);
  fireEvent.click(within(screen.getByRole("list")).getByRole("button", { name: /B/ }));
  expect(screen.getByText("Übung 2 von 2")).toBeInTheDocument();
  expect(container.querySelector("[aria-current='step']")).toHaveTextContent("B");
});

it.each([
  ["the same group", [open("Beinstrecker"), open("Beinstrecker")], "Nächster Satz"],
  ["a new group", [open("Beinstrecker"), open("Latzug")], "Nächste Übung"],
  ["a repeated exercise in a later group", [open("Beinstrecker"), { ...open("Latzug"), reps: 8, load: 40 }, open("Beinstrecker")], "Nächste Übung"],
])("shows the correct rest transition for %s", async (_, sets, label) => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  render(<Harness onState={record} sets={sets} continuous />);
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(label)).toBeInTheDocument();
  expect(within(dialog).queryByText(label === "Nächster Satz" ? "Nächste Übung" : "Nächster Satz")).not.toBeInTheDocument();
  expect(current.sets.map((set) => set.exercise)).toEqual(sets.map((set) => set.exercise));
});

it("carries a v1 plan tempo through the set logger into the active set", async () => {
  const plan = { date: "2026-12-24", gym: { planned: true, targets: [
    { exercise: "Rudern", sets: "1x8", load: "40", RIR: "2", tempo: "Tempo 3/0/1 kontrolliert" },
  ] } };
  const actuals = initializeActualsFromPlan(plan);
  actuals.gym.sets[0].load = "";
  render(<Harness onState={record} sets={actuals.gym.sets} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(/Tempo: 3-0-1-0/)).toBeInTheDocument();
  expect(plan.gym.targets[0].tempo).toBe("Tempo 3/0/1 kontrolliert");
});

it.each([
  open("Nordic Curl"),
  { ...open("Recorded name"), exercise_id: "nordic-hamstring-curl" },
])("keeps Nordic set entry available without animation or guided tempo", async (set) => {
  render(<Harness onState={record} sets={[set]} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(/Keine geführte Tempoanleitung/)).toBeInTheDocument();
  expect(within(dialog).queryByRole("progressbar")).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Animation anzeigen" })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Starten" })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Satz fertig" })).toBeInTheDocument();
});

it("schlaegt Planwerte vor, uebernimmt den vorherigen Satz und nimmt Saetze zurueck", () => {
  render(<Harness onState={record} sets={[open("Beinpresse", "148.5kg"), open("Beinpresse", "148.5kg"), open("Rudern")]} />);
  expect(screen.getByLabelText("Gewicht")).toHaveValue(148.5);
  expect(screen.getByLabelText("Wiederholungen")).toHaveValue(8);

  fireEvent.click(screen.getByRole("button", { name: "Gewicht erhöhen" }));
  fireEvent.click(screen.getByRole("button", { name: "2" }));
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(current.done).toBe(true);
  expect(current.sets[0]).toMatchObject({ reps: 8, load: 151, RIR: 2 });
  expect(screen.getByLabelText("Gewicht")).toHaveValue(151);

  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(screen.getByRole("heading", { name: "Rudern" })).toBeInTheDocument();
  expect(screen.getByLabelText("Gewicht")).toHaveValue(54); // letztes Mal

  fireEvent.click(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" }));
  expect(current.sets[1]).toMatchObject({ reps: "", load: "" });
});

it("keeps distinct personal exercises separate and preserves identity when adding a set", () => {
  const first = { ...open("Presse"), personal_exercise_id: "machine-a", exercise_id: "leg-press" };
  const second = { ...open("Presse"), personal_exercise_id: "machine-b", exercise_id: "leg-press" };
  const { container } = render(<Harness onState={record} sets={[first, second]} />);
  expect(container.querySelectorAll(".logger-list li")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Satz für Presse hinzufügen" }));
  expect(current.sets[1]).toMatchObject({ exercise: "Presse", personal_exercise_id: "machine-a", exercise_id: "leg-press" });
  expect(current.sets[2].personal_exercise_id).toBe("machine-b");
});

it("adds and restores an extra legacy set after the planned sets are complete", () => {
  const original = { ...open("Presse"), reps: 8, load: 40, RIR: 2 };
  const mounted = render(<Harness onState={record} sets={[original]} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz für Presse hinzufügen" }));
  fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "42.5" } });
  fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: "3" }));
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(current.sets).toMatchObject([original, { exercise: "Presse", reps: 10, load: 42.5, RIR: 3 }]);
  const saved = structuredClone(current.sets);
  mounted.unmount();
  render(<Harness onState={record} sets={saved} />);
  expect(screen.getByRole("img", { name: "2 von 2 Sätzen" })).toBeInTheDocument();
  expect(current.sets).toEqual(saved);
});

it("uses the variant movement instead of the generic definition", async () => {
  const set = { ...open("Latzug neutral"), exercise_id: "lat-pulldown", variant_id: "neutral-grip" };
  const getJson = vi.fn().mockResolvedValue({ personal: [], catalog: { exercises: [{
    id: "lat-pulldown", name: { de: "Latzug", en: "Lat Pulldown" }, aliases: [],
    variants: [{ id: "neutral-grip", name: { de: "Latzug neutral", en: "Neutral Pulldown" },
      aliases: [], visualization_id: "lat-pulldown-neutral-grip" }],
  }] } });
  render(<Harness onState={record} sets={[set]} getJson={getJson} />);
  const trigger = await screen.findByRole("button", { name: /Bewegung für Latzug neutral/ });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("heading", { name: "Latzug neutral" })).toBeInTheDocument();
});

it("closes the movement view on browser back without losing a draft or changing the app view", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const onBack = vi.fn();
  render(<Harness onState={record} onBack={onBack} restSince={Date.now() - 3000} sets={[open("Beinstrecker")]} />);
  fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "42" } });
  const trigger = screen.getByRole("button", { name: /Bewegung für Beinstrecker/ });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  expect(document.querySelector(".App")).toHaveAttribute("inert");
  expect(await screen.findByText("Beispieltempo:")).toBeInTheDocument();
  const depth = window.history.state.depth;
  expect(depth).toBe(1);
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(window.history.state.depth).toBe(depth - 1);
  expect(onBack).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Gewicht")).toHaveValue(42);
  expect(screen.getByRole("timer")).toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(document.querySelector(".App")).not.toHaveAttribute("inert");
  window.history.forward();
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Zurück zum Satz" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(window.history.state.depth).toBe(depth - 1);
  expect(screen.getByLabelText("Gewicht")).toHaveValue(42);
});

it("respects reduced motion, confines focus and returns it on Escape", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<Harness onState={record} sets={[open("Beinbeuger liegend")]} />);
  const trigger = screen.getByRole("button", { name: /Bewegung für Beinbeuger/ });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  expect(await screen.findByRole("button", { name: "Abspielen" })).toBeInTheDocument();
  const close = screen.getByRole("button", { name: "Zurück zum Satz" });
  const play = screen.getByRole("button", { name: "Abspielen" });
  expect(close).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  expect(play).toHaveFocus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(close).toHaveFocus();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(trigger).toHaveFocus();
  vi.unstubAllGlobals();
});

it("pauses on background and cancels animation when closed", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const request = vi.spyOn(window, "requestAnimationFrame");
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  render(<Harness onState={record} sets={[open("Latzug")]} />);
  fireEvent.click(screen.getByRole("button", { name: /Bewegung für Latzug/ }));
  expect(await screen.findByRole("button", { name: "Pause" })).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalled());
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.getByRole("button", { name: "Abspielen" })).toBeInTheDocument();
  expect(cancel).toHaveBeenCalled();
  hidden.mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Abspielen" }));
  fireEvent.click(screen.getByRole("button", { name: "Zurück zum Satz" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(cancel.mock.calls.length).toBeGreaterThanOrEqual(2);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("guides an unsupported exercise without recording repetitions until the athlete completes it", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const onRestStart = vi.fn();
  render(<Harness onState={record} onRestStart={onRestStart} sets={[open("Rudern", "40")]} />);
  fireEvent.change(screen.getByLabelText("Gewicht"), { target: { value: "42" } });
  fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "9" } });
  fireEvent.click(screen.getByRole("button", { name: "3" }));
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("progressbar", { name: "Fortschritt: Vorbereitung" })).toBeInTheDocument();
  expect(within(dialog).getByText("Vorbereitung")).toBeInTheDocument();
  expect(within(dialog).getByText("Tempoanleitung · Wiederholungen manuell erfassen")).toBeInTheDocument();
  expect(within(dialog).queryByRole("img")).not.toBeInTheDocument();
  expect(within(dialog).getByText(/Kein Tempo im Plan. Geführter Takt: 2-0-1-0/)).toBeInTheDocument();
  expect(within(dialog).getByText("8-10")).toBeInTheDocument();
  expect(within(dialog).getByText("40")).toBeInTheDocument();
  await waitFor(() => expect(frames.length).toBeGreaterThan(0));
  now.mockReturnValue(3100);
  act(() => frames.shift()(3100));
  expect(within(dialog).getByText("Wiederholung:")).toBeInTheDocument();
  now.mockReturnValue(6200);
  act(() => frames.shift()(6200));
  expect(within(dialog).getByText("Wiederholung:").parentElement).toHaveTextContent("2");
  expect(current.sets[0]).toMatchObject({ reps: "", load: "" });
  expect(onRestStart).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(current.sets[0]).toMatchObject({ reps: 9, load: 42, RIR: 3 });
  expect(onRestStart).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("stops active guidance on browser back without discarding entered values", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const onBack = vi.fn();
  render(<Harness onState={record} onBack={onBack} sets={[open("Beinstrecker")]} />);
  fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "11" } });
  const start = screen.getByRole("button", { name: "Satz beginnen" });
  start.focus();
  fireEvent.click(start);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("progressbar", { name: "Fortschritt: Vorbereitung" })).toBeInTheDocument();
  expect(within(dialog).getByRole("img")).toBeInTheDocument();
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByLabelText("Wiederholungen")).toHaveValue(11);
  expect(current.sets[0].reps).toBe("");
  expect(onBack).not.toHaveBeenCalled();
  expect(start).toHaveFocus();
  window.history.forward();
  const restored = await screen.findByRole("dialog");
  expect(await within(restored).findByRole("button", { name: "Starten" })).toBeInTheDocument();
  expect(within(restored).getByText("Vorbereitung")).toBeInTheDocument();
  window.history.back();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.getByLabelText("Wiederholungen")).toHaveValue(11);
});

it("allows an explicitly selected prefilled set and explains that completion updates it", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { ...open("Latzug", "40"), reps: 8, load: 0, RIR: 2 };
  render(<Harness onState={record} sets={[set]} />);
  fireEvent.click(screen.getByRole("button", { name: /^Latzug/ }));
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(/aktualisiert den bereits erfassten Satz/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(current.sets[0]).toMatchObject({ reps: 8, load: 0, RIR: 2 });
});

it("clears a stale movement marker on reload so a new set can be started", async () => {
  window.history.replaceState({ view: "form", depth: 1, overlay: "movement", overlayData: { mode: "active", setIndex: 0 } }, "");
  render(<Harness onState={record} sets={[open("Rudern")]} />);
  expect(window.history.state.overlay).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("progressbar", { name: "Fortschritt: Vorbereitung" })).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Anleitung stoppen" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("legt ohne Plan eine erste Uebung an", () => {
  render(<Harness onState={record} sets={[]} />);
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "Rudern" } });
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(current.sets).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Rudern" })).toBeInTheDocument();
});

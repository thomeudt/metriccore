import React, { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SetLogger from "./SetLogger.jsx";
import { playVoice, stopVoice, unlockVoice } from "../audio/voice.js";

vi.mock("../audio/voice.js", () => ({
  getVoiceMode: vi.fn(() => "sets"), playVoice: vi.fn(), stopVoice: vi.fn(),
  setVoiceMode: vi.fn(), unlockVoice: vi.fn(), preloadVoice: vi.fn(), playVoiceSample: vi.fn(),
}));

function Harness({ sets, continuous = false, onSetSaved = () => Promise.resolve(true), onRestStart = () => {}, onRestCancel = () => {}, onActiveSetChange = () => {} }) {
  const [gym, setGym] = useState({ done: true, sets });
  const [restSince] = useState(() => Date.now());
  return <div className="App"><SetLogger gym={gym} date="2026-12-24" history={[]} continuous={continuous}
    onSetSaved={onSetSaved}
    restSince={restSince} restSeconds={20} restAnnouncements onRestStart={onRestStart} onRestCancel={onRestCancel} onActiveSetChange={onActiveSetChange}
    onNestedChange={() => {}} onActualsChange={(_, __, patch, index) => {
      setGym((previous) => ({ ...previous, sets: previous.sets.map((set, i) => i === index ? { ...set, ...patch } : set) }));
    }} /></div>;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("announces new legacy sets but not an unconfirmed workout completion, corrections, or undo", () => {
  const rest = vi.fn();
  const cancel = vi.fn();
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "", rest_seconds: 30 };
  render(<Harness sets={[set, { ...set }]} onRestStart={rest} onRestCancel={cancel} />);
  expect(unlockVoice).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["set-complete"]);
  expect(unlockVoice.mock.invocationCallOrder[0]).toBeLessThan(playVoice.mock.invocationCallOrder[0]);
  expect(rest).toHaveBeenLastCalledWith(30, { announce: true });
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["set-complete"]);
  fireEvent.click(screen.getByRole("button", { name: /Übung.*2 von 2 Sätzen/ }));
  fireEvent.click(screen.getByRole("button", { name: "Satz ändern" }));
  expect(rest).toHaveBeenLastCalledWith(30, { announce: false });
  fireEvent.click(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["set-complete"]);
});

it("keeps the completion prompt playing after the active dialog closes", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  render(<Harness sets={[set, { ...set }]} />);
  expect(unlockVoice).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByRole("button", { name: "Satz fertig" });
  expect(playVoice).toHaveBeenCalledWith("ready");
  expect(unlockVoice.mock.invocationCallOrder[0]).toBeLessThan(playVoice.mock.invocationCallOrder[0]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(playVoice).toHaveBeenCalledWith("set-complete");
  const completion = playVoice.mock.calls.findIndex(([name]) => name === "set-complete");
  expect(Math.max(...stopVoice.mock.invocationCallOrder)).toBeLessThan(playVoice.mock.invocationCallOrder[completion]);
});

it("keeps the final workout prompt playing after closing the v2 completion view", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  render(<Harness sets={[set]} continuous />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  expect(await within(dialog).findByRole("heading", { name: "Einheit abgeschlossen" })).toBeInTheDocument();
  const completion = playVoice.mock.calls.findIndex(([name]) => name === "workout-complete");
  expect(completion).toBeGreaterThanOrEqual(0);
  fireEvent.click(within(dialog).getByRole("button", { name: "Fertig" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(Math.max(0, ...stopVoice.mock.invocationCallOrder)).toBeLessThan(playVoice.mock.invocationCallOrder[completion]);
});

it("announces workout completion only after a successful final save", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  let confirmSave;
  const save = () => new Promise((resolve) => { confirmSave = resolve; });
  render(<Harness sets={[set]} continuous onSetSaved={save} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(confirmSave).toBeTypeOf("function"));
  expect(playVoice).not.toHaveBeenCalledWith("workout-complete");
  await act(async () => confirmSave(true));
  expect(await within(dialog).findByRole("heading", { name: "Einheit abgeschlossen" })).toBeInTheDocument();
  expect(playVoice).toHaveBeenCalledWith("workout-complete");
});

it("does not announce workout completion when the final save is rejected", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  render(<Harness sets={[set]} continuous onSetSaved={() => Promise.resolve(false)} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  expect(await within(dialog).findByText(/Der Satz wurde nicht bestätigt/)).toBeInTheDocument();
  expect(playVoice).not.toHaveBeenCalledWith("workout-complete");
});

it.each([true, false])("announces a non-final v2 set only after successful confirmation (%s)", async (confirmed) => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  let resolveSave;
  const save = () => new Promise((resolve) => { resolveSave = resolve; });
  render(<Harness sets={[set, { ...set }]} continuous onSetSaved={save} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(resolveSave).toBeTypeOf("function"));
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("set-complete");
  await act(async () => resolveSave(confirmed));
  const completions = playVoice.mock.calls.filter(([name]) => name === "set-complete");
  expect(completions).toHaveLength(confirmed ? 1 : 0);
  if (confirmed) expect(completions[0][1]).toEqual(expect.any(Number));
});

it("does not play a pending set prompt after leaving the rest view", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  let resolveSave;
  render(<Harness sets={[set, { ...set }]} continuous onSetSaved={() => new Promise((resolve) => { resolveSave = resolve; })} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  await waitFor(() => expect(resolveSave).toBeTypeOf("function"));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await act(async () => resolveSave(true));
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("set-complete");
});

it("preserves the final prompt when the completion view is dismissed with Escape", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  render(<Harness sets={[set]} continuous />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(await within(dialog).findByRole("button", { name: "Satz fertig" }));
  await within(dialog).findByRole("heading", { name: "Einheit abgeschlossen" });
  const completion = playVoice.mock.calls.findIndex(([name]) => name === "workout-complete");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(completion).toBeGreaterThanOrEqual(0);
  expect(Math.max(0, ...stopVoice.mock.invocationCallOrder)).toBeLessThan(playVoice.mock.invocationCallOrder[completion]);
});

it("suppresses planned rest prompts while an active set is open", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "" };
  const active = vi.fn();
  render(<Harness sets={[set, { ...set }]} onActiveSetChange={active} />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByRole("button", { name: "Anleitung stoppen" });
  expect(active).toHaveBeenLastCalledWith(true);
  playVoice.mockClear();
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(21000);
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("rest-ten-seconds");
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("next-set");
  vi.useRealTimers();
  fireEvent.click(within(dialog).getByRole("button", { name: "Anleitung stoppen" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(active).toHaveBeenLastCalledWith(false);
});

it.each([
  { confirmed: true, delay: 5000, expected: ["rest-ten-seconds", "next-set"] },
  { confirmed: false, delay: 5000, expected: [] },
  { reject: true, delay: 5000, expected: [] },
  { confirmed: true, delay: 25000, expected: [] },
])("only schedules future rest prompts after save confirmation ($confirmed, $reject, $delay ms)", async ({ confirmed, reject, delay, expected }) => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "", rest_seconds: 20 };
  let resolveSave;
  let rejectSave;
  const warn = reject ? vi.spyOn(console, "warn").mockImplementation(() => {}) : null;
  function Flow() {
    const [gym, setGym] = useState({ done: true, sets: [set, { ...set }] });
    const [rest, setRest] = useState(null);
    return <div className="App"><SetLogger gym={gym} date="2026-12-24" history={[]} continuous
      restSince={rest?.since} restSeconds={rest?.seconds} restAnnouncements={rest?.announce}
      onRestStart={(seconds, { announce }) => setRest({ since: Date.now(), seconds, announce })}
      onRestCancel={() => setRest((previous) => previous ? { ...previous, announce: false } : previous)}
      onSetSaved={() => new Promise((resolve, rejectPromise) => { resolveSave = resolve; rejectSave = rejectPromise; })}
      onNestedChange={() => {}} onActualsChange={(_, __, patch, index) => {
        setGym((previous) => ({ ...previous, sets: previous.sets.map((item, i) => i === index ? { ...item, ...patch } : item) }));
      }} /></div>;
  }
  render(<Flow />);
  await import("../movement/RestSetView.jsx");
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("rest-ten-seconds");
  expect(playVoice.mock.calls.map(([name]) => name)).not.toContain("next-set");
  await act(async () => reject ? rejectSave(new Error("save failed")) : resolveSave(confirmed));
  playVoice.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  const cues = playVoice.mock.calls.map(([name]) => name);
  expect(cues).toEqual(expected);
  warn?.mockRestore();
});

it("shifts full-screen v2 rest cues when the athlete adds thirty seconds", async () => {
  window.history.replaceState({ view: "form", depth: 0 }, "");
  const set = { exercise: "Übung", planned_reps: "8", planned_load: "40", reps: "", load: "", RIR: "", rest_seconds: 20 };
  function Flow() {
    const [gym, setGym] = useState({ done: true, sets: [set, { ...set }] });
    const [rest, setRest] = useState(null);
    return <div className="App"><SetLogger gym={gym} date="2026-12-24" history={[]} continuous
      restSince={rest?.since} restSeconds={rest?.seconds} restAnnouncements={rest?.announce}
      onRestStart={(seconds, { announce }) => setRest({ since: Date.now(), seconds, announce })}
      onRestExtend={({ since, seconds }) => setRest((previous) => ({ ...previous, since, seconds }))}
      onRestCancel={() => setRest((previous) => previous ? { ...previous, announce: false } : previous)}
      onNestedChange={() => {}} onSetSaved={() => Promise.resolve(true)}
      onActualsChange={(_, __, patch, index) => {
        setGym((previous) => ({ ...previous, sets: previous.sets.map((item, i) => i === index ? { ...item, ...patch } : item) }));
      }} /></div>;
  }
  render(<Flow />);
  fireEvent.click(screen.getByRole("button", { name: "Satz beginnen" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByRole("button", { name: "Satz fertig" });
  await import("../movement/RestSetView.jsx");
  vi.useFakeTimers();
  fireEvent.click(within(dialog).getByRole("button", { name: "Satz fertig" }));
  await act(async () => { await import("../movement/RestSetView.jsx"); });
  fireEvent.click(within(dialog).getByRole("button", { name: "+30 s" }));
  playVoice.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(playVoice).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["rest-ten-seconds"]);
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["rest-ten-seconds", "next-set"]);
});

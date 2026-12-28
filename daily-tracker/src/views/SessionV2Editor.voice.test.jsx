import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SessionV2Editor from "./SessionV2Editor.jsx";
import { playVoice } from "../audio/voice.js";

vi.mock("../audio/voice.js", () => ({
  getVoiceMode: vi.fn(() => "sets"), playVoice: vi.fn(), stopVoice: vi.fn(),
  setVoiceMode: vi.fn(), unlockVoice: vi.fn(), preloadVoice: vi.fn(), playVoiceSample: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  sessionStorage.clear();
});

it.each([
  { ambiguous: false, seconds: 20, cues: ["rest-ten-seconds", "next-set"] },
  { ambiguous: true, seconds: 20, cues: [] },
  { ambiguous: false, seconds: undefined, cues: [] },
])("uses only an unambiguous planned rest for manually started pauses ($ambiguous, $seconds)", async ({ ambiguous, seconds, cues }) => {
  const date = "2026-03-02";
  const exercise = { exercise_id: "press", recorded_name: "Presse", sets: [{ count: 2, rest_seconds: seconds }] };
  const plan = { version: "DAY_PLAN v2", date, sessions: [{
    session_id: "planned", sport: "strength", exercises: ambiguous ? [exercise, exercise] : [exercise],
  }] };
  const actual = { version: "DAILY_ACTUALS v2", date, sessions: [{
    session_id: "actual", planned_session_id: "planned", sport: "strength", sets: [
      { set_id: "one", exercise_id: "press", recorded_name: "Presse", reps: 8, load: { value: 40, unit: "kg" } },
      { set_id: "two", exercise_id: "press", recorded_name: "Presse", reps: null, load: null },
    ],
  }] };
  const getJson = vi.fn(async (path) => path.includes("/plans/")
    ? { day: plan, revision: 1 } : { day: actual, revision: 1 });
  render(<SessionV2Editor date={date} draftOwner="test-user" getJson={getJson}
    putJson={vi.fn()} postJson={vi.fn()} onDirtyChange={vi.fn()} onBusyChange={vi.fn()} onClose={vi.fn()} />);
  await screen.findByLabelText("Ziel, Einheit 1");
  const buttons = await screen.findAllByRole("button", { name: "Satz abgeschlossen · Pause starten" });
  vi.useFakeTimers();
  fireEvent.click(buttons[0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(cues);
  expect(screen.getByRole("timer")).toHaveTextContent("Pause 0:21");
});

it.each([null, { value: null, unit: "kg" }])("keeps the outer rest after saving a set without load and announces a manual pause (%j)", async (load) => {
  const date = "2026-03-02";
  const plan = { version: "DAY_PLAN v2", date, sessions: [{
    session_id: "planned", sport: "strength", exercises: [{
      exercise_id: "press", recorded_name: "Presse", sets: [{ count: 2, rest_seconds: 20 }],
    }],
  }] };
  const actual = { version: "DAILY_ACTUALS v2", date, sessions: [{
    session_id: "actual", planned_session_id: "planned", sport: "strength", sets: [
      { set_id: "one", exercise_id: "press", recorded_name: "Presse", reps: null, load },
      { set_id: "two", exercise_id: "press", recorded_name: "Presse", reps: null, load: { value: 40, unit: "lb" } },
    ],
  }] };
  const getJson = vi.fn(async (path) => {
    if (path.startsWith("/v2/sessions/timeline?")) return {
      kind: "actual", items: [], pagination: { offset: 0, limit: 100, total: 0, hasMore: false, nextOffset: null },
    };
    return path.includes("/plans/") ? { day: plan, revision: 1 } : { day: actual, revision: 1 };
  });
  const putJson = vi.fn(async (_path, day) => ({ day, revision: 2 }));
  render(<SessionV2Editor date={date} draftOwner="test-user" getJson={getJson}
    putJson={putJson} postJson={vi.fn()} onDirtyChange={vi.fn()} onBusyChange={vi.fn()} onClose={vi.fn()} />);
  const finish = await screen.findByRole("button", { name: "Satz fertig" });
  fireEvent.change(screen.getByLabelText("Wiederholungen"), { target: { value: "8" } });
  expect(finish).toBeEnabled();
  fireEvent.click(finish);
  expect(await screen.findByRole("timer")).toHaveTextContent("Pause 0:00");
  expect(putJson.mock.calls[0][1].sessions[0].sets[0]).toMatchObject({ reps: 8, load });
  playVoice.mockClear();
  vi.useFakeTimers();
  fireEvent.click(screen.getAllByRole("button", { name: "Satz abgeschlossen · Pause starten" })[0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["rest-ten-seconds", "next-set"]);
  expect(screen.getByRole("timer")).toHaveTextContent("Pause 0:21");
});

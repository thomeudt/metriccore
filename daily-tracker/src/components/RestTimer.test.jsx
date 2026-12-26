import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RestTimer from "./RestTimer.jsx";
import { getVoiceMode, playVoice } from "../audio/voice.js";

vi.mock("../audio/voice.js", () => ({ getVoiceMode: vi.fn(), playVoice: vi.fn() }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
  getVoiceMode.mockReturnValue("sets");
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("announces ten seconds and the end of a planned rest in order", () => {
  render(<RestTimer since={Date.now()} plannedSeconds={20} announcementsEnabled />);
  act(() => vi.advanceTimersByTime(10000));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["rest-ten-seconds"]);
  act(() => vi.advanceTimersByTime(10000));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["rest-ten-seconds", "next-set"]);
});

it("does not invent a rest time or replay a cue missed while guidance was open", () => {
  const since = Date.now();
  const { rerender } = render(<RestTimer since={since} announcementsEnabled />);
  act(() => vi.advanceTimersByTime(30000));
  expect(playVoice).not.toHaveBeenCalled();
  rerender(<RestTimer since={since} plannedSeconds={40} announcementsEnabled={false} />);
  act(() => vi.advanceTimersByTime(1000));
  rerender(<RestTimer since={since} plannedSeconds={40} announcementsEnabled />);
  act(() => vi.advanceTimersByTime(9000));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["next-set"]);
});

it("does not announce ten seconds for rests shorter than twenty seconds", () => {
  render(<RestTimer since={Date.now()} plannedSeconds={15} announcementsEnabled />);
  act(() => vi.advanceTimersByTime(15000));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["next-set"]);
});

it("discards a rest cue reached while the page is hidden", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  render(<RestTimer since={Date.now()} plannedSeconds={20} announcementsEnabled />);
  act(() => vi.advanceTimersByTime(9000));
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  act(() => vi.advanceTimersByTime(2000));
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  act(() => vi.advanceTimersByTime(9000));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["next-set"]);
  hidden.mockRestore();
});

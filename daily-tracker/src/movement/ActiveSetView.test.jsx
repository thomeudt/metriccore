import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ActiveSetView from "./ActiveSetView.jsx";
import { getVoiceMode, playVoice, playVoiceSample, preloadVoice, setVoiceMode, stopVoice, unlockVoice } from "../audio/voice.js";

vi.mock("./exercises.js", () => ({ exercises: [
  { id: "reviewed", review: { status: "approved" } },
  { id: "lift", voiceCues: "lift", review: { status: "approved" } },
  { id: "static", voiceCues: "static", review: { status: "approved" } },
] }));
vi.mock("./MovementFigure.jsx", () => ({ default: () => <svg role="img" aria-label="Bewegung" /> }));
vi.mock("../audio/voice.js", () => ({
  getVoiceMode: vi.fn(() => "off"), playVoice: vi.fn(), stopVoice: vi.fn(),
  setVoiceMode: vi.fn(), unlockVoice: vi.fn(), preloadVoice: vi.fn(), playVoiceSample: vi.fn(),
}));

it.each([
  ["lift", "Heben", "concentric", "Absenken", "eccentric"],
  ["reviewed", "Bewegen", "move", "Ablassen", "lower"],
  ["unknown", "Bewegen", "move", "Ablassen", "lower"],
  ["static", "Bewegen", null, "Ablassen", null],
])("keeps phase labels and cues aligned for %s", (id, upLabel, upClip, downLabel, downClip) => {
  vi.clearAllMocks();
  getVoiceMode.mockReturnValue("tempo");
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const { unmount } = render(<ActiveSetView id={id} name="Übung" tempo="1111" prescription={{}}
    startImmediately onClose={() => {}} onComplete={() => {}} canComplete />);
  const tick = (time) => {
    now.mockReturnValue(time);
    act(() => frames.at(-1)(time));
  };
  tick(1800);
  expect(playVoice).toHaveBeenLastCalledWith("set-start", 1800);
  tick(3000);
  expect(screen.getByRole("progressbar", { name: `Fortschritt: ${upLabel}` })).toBeInTheDocument();
  expect(playVoice).toHaveBeenCalledTimes(1);
  for (const [time, label, clip] of [
    [4000, "Halten", id === "static" ? null : "hold"],
    [5000, downLabel, downClip],
    [6000, "Halten", id === "static" ? null : "hold"],
    [7000, upLabel, upClip],
  ]) {
    const previousCalls = playVoice.mock.calls.length;
    tick(time);
    expect(screen.getByRole("progressbar", { name: `Fortschritt: ${label}` })).toBeInTheDocument();
    expect(playVoice).toHaveBeenCalledTimes(previousCalls + (clip ? 1 : 0));
    if (clip) expect(playVoice).toHaveBeenLastCalledWith(clip, time);
  }
  unmount();
  getVoiceMode.mockReturnValue("off");
  vi.restoreAllMocks();
});

it.each([
  ["Tempo 3010 kontrolliert", "Tempo: 3-0-1-0"],
  ["langsam und kontrolliert", "Im Plan: langsam und kontrolliert. Geführter Takt: 2-0-1-0"],
  ["  ", "Kein Tempo im Plan. Geführter Takt: 2-0-1-0"],
])("shows the plan tempo or fallback for %s", (tempo, expected) => {
  render(<ActiveSetView id="reviewed" name="Übung" tempo={tempo} prescription={{}}
    startImmediately={false} onClose={() => {}} onComplete={() => {}} canComplete />);
  expect(screen.getByText((_, element) => element.tagName === "P" && element.textContent.includes(expected))).toBeInTheDocument();
});

it("keeps approved animations off for reduced motion until explicitly enabled", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<ActiveSetView id="reviewed" name="Übung" tempo="3011" prescription={{ reps: "8-10", load: "40 kg", rir: 2 }}
    startImmediately={false} onClose={() => {}} onComplete={() => {}} canComplete />);
  expect(screen.queryByRole("img", { name: "Bewegung" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Starten" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Animation anzeigen" }));
  expect(screen.getByRole("img", { name: "Bewegung" })).toBeInTheDocument();
  vi.unstubAllGlobals();
});

it("does not start phase playback or announcements for Nordic curls", () => {
  vi.clearAllMocks();
  getVoiceMode.mockReturnValue("tempo");
  const frames = vi.spyOn(window, "requestAnimationFrame");
  const { unmount } = render(<ActiveSetView id="nordic-hamstring-curl" name="Nordic Curl" tempo="3010"
    prescription={{}} startImmediately onClose={() => {}} onComplete={() => {}} canComplete />);
  expect(frames).not.toHaveBeenCalled();
  expect(playVoice).not.toHaveBeenCalled();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Satz fertig" })).toBeInTheDocument();
  unmount();
  getVoiceMode.mockReturnValue("off");
  vi.restoreAllMocks();
});

it("announces one-second tempo phases beyond the first two repetitions", () => {
  getVoiceMode.mockReturnValue("tempo");
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const { unmount } = render(<ActiveSetView id="lift" name="Übung" tempo="1111" prescription={{}}
    startImmediately onClose={() => {}} onComplete={() => {}} canComplete />);
  const tick = (time) => {
    now.mockReturnValue(time);
    act(() => frames.at(-1)(time));
  };
  for (const time of [1800, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000, 14000, 15000]) tick(time);
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual([
    "set-start", "hold", "eccentric", "hold", "concentric", "hold", "eccentric", "hold",
    "concentric", "hold", "eccentric", "hold", "concentric",
  ]);
  expect(screen.getByText("Heben")).toBeInTheDocument();
  unmount();
  playVoice.mockClear();
  getVoiceMode.mockReturnValue("off");
  vi.restoreAllMocks();
});

it("enables voice from a button and reports sample playback or errors", async () => {
  vi.clearAllMocks();
  getVoiceMode.mockReturnValue("off");
  let resolveSample;
  playVoiceSample.mockReturnValueOnce(new Promise((resolve) => { resolveSample = resolve; }))
    .mockRejectedValueOnce(new Error("Audiofehler"));
  const { unmount } = render(<ActiveSetView id="lift" name="Übung" tempo="1111" prescription={{}}
    startImmediately={false} onClose={() => {}} onComplete={() => {}} canComplete />);
  expect(preloadVoice).not.toHaveBeenCalled();
  expect(screen.queryByText("Auch im Lautlos-Modus hörbar. Musik auf diesem iPhone kann dabei anhalten.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mit Tempo" }));
  expect(screen.queryByRole("button", { name: "Ansage testen" })).not.toBeInTheDocument();
  expect(setVoiceMode).toHaveBeenCalledWith("tempo");
  expect(unlockVoice).toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Wird geladen");
  await act(async () => resolveSample());
  expect(await screen.findByRole("status")).toHaveTextContent("Abgespielt");
  expect(preloadVoice).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Aus" }));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Mit Tempo" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Audiofehler"));
  fireEvent.click(screen.getByRole("button", { name: "Aus" }));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  unmount();
  unlockVoice.mockClear();
  playVoice.mockClear();
  preloadVoice.mockClear();
  setVoiceMode.mockClear();
  getVoiceMode.mockReturnValue("off");
});

it("stops audio on pause and does not repeat preparation cues on resume", () => {
  getVoiceMode.mockReturnValue("tempo");
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const { unmount } = render(<ActiveSetView id="reviewed" name="Übung" tempo="1111" prescription={{}}
    startImmediately onClose={() => {}} onComplete={() => {}} canComplete />);
  now.mockReturnValue(1800);
  act(() => frames.at(-1)(1800));
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  expect(stopVoice).toHaveBeenCalled();
  now.mockReturnValue(100000);
  fireEvent.click(screen.getByRole("button", { name: "Fortsetzen" }));
  now.mockReturnValue(102200);
  act(() => frames.at(-1)(102200));
  expect(playVoice.mock.calls.map(([name]) => name)).toEqual(["set-start", "hold"]);
  unmount();
  playVoice.mockClear();
  stopVoice.mockClear();
  getVoiceMode.mockReturnValue("off");
  vi.restoreAllMocks();
});

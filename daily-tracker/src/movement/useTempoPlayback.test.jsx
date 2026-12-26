import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { parseTempo } from "./tempo.js";
import { useTempoPlayback } from "./useTempoPlayback.js";
import { useScreenWakeLock } from "./useScreenWakeLock.js";

it("pauses and resumes countdown without drift and stops when the page is hidden", () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  const onEvents = vi.fn();
  const tempo = parseTempo("3011");
  const { result, unmount } = renderHook(() => useTempoPlayback(tempo, { preparationMs: 3000, onEvents }));
  expect(result.current.preparationSeconds).toBe(3);
  act(() => result.current.play());
  now.mockReturnValue(1000);
  act(() => frames.shift()(1000));
  expect(result.current.preparationSeconds).toBe(2);
  act(() => result.current.pause());
  now.mockReturnValue(100000);
  expect(result.current.elapsed).toBe(-2000);
  act(() => result.current.play());
  now.mockReturnValue(102100);
  act(() => frames.at(-1)(102100));
  expect(result.current.preparing).toBe(false);
  expect(result.current.elapsedSetMs).toBe(100);
  expect(result.current.guidedRepetition).toBe(1);
  expect(onEvents).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ type: "phase-transition", phase: "concentric", atMs: 0 }),
  ]), 100);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(result.current.playing).toBe(false);
  expect(cancel).toHaveBeenCalled();
  act(() => result.current.play());
  expect(result.current.playing).toBe(false);
  unmount();
  vi.restoreAllMocks();
});

it("releases a wake lock that arrives after guidance has stopped", async () => {
  let resolve;
  const release = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn(() => new Promise((done) => { resolve = done; }));
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const { rerender, unmount } = renderHook(({ active }) => useScreenWakeLock(active), { initialProps: { active: true } });
  expect(request).toHaveBeenCalledWith("screen");
  rerender({ active: false });
  await act(async () => { resolve({ release }); });
  expect(release).toHaveBeenCalledOnce();
  unmount();
  delete navigator.wakeLock;
});

it("releases an acquired wake lock when guidance pauses", async () => {
  const release = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue({ release });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  const { rerender, unmount } = renderHook(({ active }) => useScreenWakeLock(active), { initialProps: { active: true } });
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  await act(async () => {});
  rerender({ active: false });
  expect(release).toHaveBeenCalledOnce();
  unmount();
  delete navigator.wakeLock;
});

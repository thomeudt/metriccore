import { afterEach, expect, it, vi } from "vitest";
import { getVoiceMode, playVoice, setVoiceMode, stopVoice } from "./voice.js";

afterEach(() => {
  setVoiceMode("off");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("does not load audio while disabled and rejects hidden or late cues", async () => {
  const fetchAudio = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  const starts = vi.fn();
  const stops = vi.fn();
  const resume = vi.fn(function () { this.state = "running"; return Promise.resolve(); });
  let audio;
  class FakeAudioContext {
    state = "suspended";
    currentTime = 0;
    destination = {};
    constructor() { audio = this; }
    resume = resume;
    decodeAudioData = vi.fn().mockResolvedValue({});
    createBufferSource() { return { connect: vi.fn(), start: starts, stop: stops }; }
    createGain() { return { connect: vi.fn(), gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } }; }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("fetch", fetchAudio);
  Object.defineProperty(navigator, "audioSession", { configurable: true, value: { type: "auto" } });
  setVoiceMode("off");
  expect(getVoiceMode()).toBe("off");
  await playVoice("ready");
  expect(fetchAudio).not.toHaveBeenCalled();

  setVoiceMode("sets");
  expect(navigator.audioSession.type).toBe("ambient");
  expect(resume).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(starts).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(fetchAudio).toHaveBeenCalledTimes(9));
  audio.state = "interrupted";
  document.dispatchEvent(new Event("pointerdown"));
  expect(resume).toHaveBeenCalledTimes(2);
  await playVoice("hold", performance.now() - 301);
  expect(starts).toHaveBeenCalledTimes(1);
  expect(stops).not.toHaveBeenCalled();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await playVoice("hold");
  expect(starts).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  await playVoice("hold");
  expect(stops).toHaveBeenCalledTimes(1);
  expect(starts).toHaveBeenCalledTimes(2);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  starts.mockImplementationOnce(() => { throw new Error("Audio unavailable"); });
  await expect(playVoice("hold")).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalled();
  stopVoice();
  delete navigator.audioSession;
});

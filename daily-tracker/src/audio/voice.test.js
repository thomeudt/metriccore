import { existsSync, readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

let listeners = [];

async function setup({ stored = null, stuckFirst = false, stuckFirstDecode = false, fetchAudio, audioSession = { type: "auto" } } = {}) {
  vi.resetModules();
  localStorage.clear();
  if (stored) localStorage.setItem("metriccore.voice", stored);
  const addListener = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
    if (["touchend", "click", "keydown", "visibilitychange"].includes(type)) listeners.push([type, listener, options]);
    return addListener(type, listener, options);
  });
  const contexts = [];
  const started = [];
  const stopSource = vi.fn();
  class FakeAudioContext {
    state = "suspended";
    currentTime = 0;
    sampleRate = 44100;
    destination = {};
    constructor() { this.sessionTypeAtCreation = navigator.audioSession?.type; contexts.push(this); }
    createBuffer() { return { silent: true }; }
    createBufferSource() {
      return {
        connect: vi.fn(),
        start() { started.push(this.buffer); },
        stop: stopSource,
      };
    }
    createGain() {
      return { connect: vi.fn(), gain: { value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } };
    }
    decodeAudioData = vi.fn(() => stuckFirstDecode && this === contexts[0]
      ? new Promise(() => {}) : Promise.resolve({ decoded: true }));
    resume = vi.fn(() => {
      if (stuckFirst && this === contexts[0]) return new Promise(() => {});
      this.state = "running";
      this.onstatechange?.();
      return Promise.resolve();
    });
    close = vi.fn(() => { this.state = "closed"; this.onstatechange?.(); return Promise.resolve(); });
  }
  const fetchMock = fetchAudio || vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("fetch", fetchMock);
  if (audioSession) Object.defineProperty(navigator, "audioSession", { configurable: true, value: audioSession });
  else delete navigator.audioSession;
  const voice = await import("./voice.js");
  return { voice, contexts, started, fetchMock, stopSource };
}

afterEach(async () => {
  vi.useRealTimers();
  await vi.dynamicImportSettled();
  for (const [type, listener, options] of listeners) document.removeEventListener(type, listener, options);
  listeners = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete navigator.audioSession;
  localStorage.clear();
});

it("does not create a context or load files while voice is off", async () => {
  const { voice, contexts, fetchMock } = await setup();
  document.dispatchEvent(new Event("touchend"));
  document.dispatchEvent(new Event("click"));
  voice.preloadVoice();
  await voice.playVoice("ready");
  expect(contexts).toHaveLength(0);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not start delayed file requests after voice is switched off", async () => {
  const { voice, fetchMock } = await setup({ stored: "sets" });
  voice.preloadVoice();
  voice.setVoiceMode("off");
  await vi.dynamicImportSettled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(["touchend", "click"])("unlocks saved voice mode on %s but not pointerdown", async (gesture) => {
  const { voice, contexts, started } = await setup({ stored: "tempo" });
  expect(voice.getVoiceMode()).toBe("tempo");
  expect(listeners.filter(([type]) => ["touchend", "click", "keydown"].includes(type))
    .every(([, , options]) => options === true)).toBe(true);
  document.dispatchEvent(new Event("pointerdown"));
  document.dispatchEvent(new Event("touchstart"));
  expect(contexts).toHaveLength(0);
  document.dispatchEvent(new Event(gesture));
  expect(contexts).toHaveLength(1);
  expect(contexts[0].sessionTypeAtCreation).toBe("playback");
  expect(navigator.audioSession.type).toBe("playback");
  expect(started[0]).toEqual({ silent: true });
  expect(contexts[0].resume).toHaveBeenCalledOnce();
  await voice.playVoice("hold");
  expect(started).toContainEqual({ decoded: true });
});

it("closes a stuck context after one second and never waits on its resume promise", async () => {
  const { voice, contexts, started } = await setup({ stored: "sets", stuckFirst: true });
  vi.useFakeTimers();
  document.dispatchEvent(new Event("touchend"));
  expect(contexts[0].state).toBe("suspended");
  await vi.advanceTimersByTimeAsync(1000);
  expect(contexts[0].close).toHaveBeenCalledOnce();
  navigator.audioSession.type = "auto";
  document.dispatchEvent(new Event("click"));
  expect(contexts).toHaveLength(2);
  expect(contexts[1].sessionTypeAtCreation).toBe("playback");
  expect(contexts[1].state).toBe("running");
  await voice.playVoice("hold");
  expect(started).toContainEqual({ decoded: true });
});

it("leaves audio session untouched when voice starts and remains off", async () => {
  const session = { type: "playback" };
  const { voice, contexts } = await setup({ audioSession: session });
  voice.setVoiceMode("off");
  document.dispatchEvent(new Event("click"));
  expect(session.type).toBe("playback");
  expect(contexts).toHaveLength(0);
});

it("stops and closes before restoring auto, and can be enabled again", async () => {
  const { voice, contexts, stopSource } = await setup({ stored: "sets" });
  document.dispatchEvent(new Event("click"));
  await voice.playVoice("hold");
  let finishClose;
  contexts[0].close.mockImplementation(() => new Promise((resolve) => { finishClose = resolve; }));
  voice.setVoiceMode("off");
  expect(contexts[0].close).toHaveBeenCalledOnce();
  expect(stopSource).toHaveBeenCalledOnce();
  expect(stopSource.mock.invocationCallOrder[0]).toBeLessThan(contexts[0].close.mock.invocationCallOrder[0]);
  expect(navigator.audioSession.type).toBe("playback");
  voice.setVoiceMode("off");
  finishClose();
  await vi.waitFor(() => expect(navigator.audioSession.type).toBe("auto"));
  voice.setVoiceMode("tempo");
  document.dispatchEvent(new Event("click"));
  expect(contexts[1].sessionTypeAtCreation).toBe("playback");
  await expect(voice.playVoiceSample()).resolves.toBeUndefined();
});

it("does not reset a newly enabled session when an earlier close finishes", async () => {
  const { voice, contexts } = await setup({ stored: "sets" });
  document.dispatchEvent(new Event("click"));
  let finishClose;
  contexts[0].close.mockImplementation(() => new Promise((resolve) => { finishClose = resolve; }));
  voice.setVoiceMode("off");
  voice.setVoiceMode("tempo");
  document.dispatchEvent(new Event("click"));
  expect(contexts[1].sessionTypeAtCreation).toBe("playback");
  finishClose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(navigator.audioSession.type).toBe("playback");
  await expect(voice.playVoiceSample()).resolves.toBeUndefined();
});

it("waits for a recovery close before restoring auto when switched off", async () => {
  const { voice, contexts } = await setup({ stored: "sets", stuckFirst: true });
  vi.useFakeTimers();
  document.dispatchEvent(new Event("touchend"));
  let finishClose;
  contexts[0].close.mockImplementation(() => new Promise((resolve) => { finishClose = resolve; }));
  await vi.advanceTimersByTimeAsync(1000);
  voice.setVoiceMode("off");
  expect(navigator.audioSession.type).toBe("playback");
  finishClose();
  await vi.advanceTimersByTimeAsync(0);
  expect(navigator.audioSession.type).toBe("auto");
});

it.each([
  { title: "missing", session: null },
  { title: "throwing", session: { get type() { return "auto"; }, set type(_value) { throw new Error("not supported"); } } },
])("plays normally when audioSession is $title", async ({ session }) => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { voice, started } = await setup({ stored: "sets", audioSession: session });
  document.dispatchEvent(new Event("click"));
  await expect(voice.playVoiceSample()).resolves.toBeUndefined();
  expect(started).toContainEqual({ decoded: true });
  voice.setVoiceMode("off");
  voice.setVoiceMode("sets");
  document.dispatchEvent(new Event("click"));
  await expect(voice.playVoiceSample()).resolves.toBeUndefined();
  if (session) expect(warning).toHaveBeenCalled();
});

it("reuses decoded clips after a suspended context is replaced", async () => {
  const { voice, contexts } = await setup({ stored: "sets" });
  document.dispatchEvent(new Event("touchend"));
  await vi.waitFor(() => expect(contexts[0].decodeAudioData).toHaveBeenCalledTimes(11));
  contexts[0].state = "suspended";
  contexts[0].resume.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  document.dispatchEvent(new Event("touchend"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(contexts[0].close).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event("click"));
  await voice.playVoice("hold");
  expect(contexts[1].decodeAudioData).not.toHaveBeenCalled();
});

it("does not reuse a pending decode from a replaced context", async () => {
  const { voice, contexts, started } = await setup({ stored: "sets", stuckFirst: true, stuckFirstDecode: true });
  document.dispatchEvent(new Event("touchend"));
  await vi.waitFor(() => expect(contexts[0].decodeAudioData).toHaveBeenCalledTimes(11));
  await vi.waitFor(() => expect(contexts[0].close).toHaveBeenCalledOnce(), { timeout: 1500 });
  document.dispatchEvent(new Event("click"));
  await voice.playVoice("hold");
  expect(contexts[1].decodeAudioData).toHaveBeenCalled();
  expect(started).toContainEqual({ decoded: true });
});

it("plays a timed cue if the current context resumes within its deadline", async () => {
  const { voice, contexts, started } = await setup({ stored: "sets" });
  document.dispatchEvent(new Event("touchend"));
  await vi.waitFor(() => expect(contexts[0].decodeAudioData).toHaveBeenCalledTimes(11));
  contexts[0].state = "suspended";
  contexts[0].resume.mockImplementation(() => new Promise(() => {}));
  document.dispatchEvent(new Event("click"));
  const cue = voice.playVoice("hold");
  await Promise.resolve();
  contexts[0].state = "running";
  contexts[0].onstatechange();
  await cue;
  expect(started).toContainEqual({ decoded: true });
});

it("reports the specific unlock failure to the sample", async () => {
  const { voice } = await setup({ stored: "sets" });
  vi.stubGlobal("AudioContext", undefined);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  document.dispatchEvent(new Event("click"));
  await expect(voice.playVoiceSample()).rejects.toThrow("Web Audio API wird nicht unterstützt");
});

it("plays a slowly loaded sample but still discards late timed cues", async () => {
  let resolveReady;
  const readyResponse = new Promise((resolve) => { resolveReady = resolve; });
  const fetchAudio = vi.fn((url) => String(url).includes("ready")
    ? readyResponse : Promise.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }));
  const { voice, started } = await setup({ stored: "tempo", fetchAudio });
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  document.dispatchEvent(new Event("touchend"));
  const sample = voice.playVoiceSample();
  await vi.waitFor(() => expect(fetchAudio.mock.calls.some(([url]) => String(url).includes("ready"))).toBe(true));
  now.mockReturnValue(2000);
  resolveReady({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  await sample;
  expect(started.filter((buffer) => buffer?.decoded)).toHaveLength(1);
  await voice.playVoice("hold", 1699);
  expect(started.filter((buffer) => buffer?.decoded)).toHaveLength(1);
});

it("discards hidden cues and contains playback errors", async () => {
  const { voice, contexts, started } = await setup({ stored: "sets" });
  document.dispatchEvent(new Event("click"));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await voice.playVoice("hold");
  expect(started.filter((buffer) => buffer?.decoded)).toHaveLength(0);
  hidden.mockReturnValue(false);
  vi.spyOn(contexts[0], "createBufferSource").mockReturnValue({
    connect: vi.fn(), start: () => { throw new Error("Audio unavailable"); }, stop: vi.fn(),
  });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(voice.playVoice("hold")).resolves.toBeUndefined();
  expect(warning).toHaveBeenCalled();
});

it("reports a sample that cannot be unlocked within five seconds", async () => {
  const { voice } = await setup({ stored: "sets", stuckFirst: true });
  vi.useFakeTimers();
  document.dispatchEvent(new Event("touchend"));
  const result = expect(voice.playVoiceSample()).rejects.toThrow("5 Sekunden");
  await vi.advanceTimersByTimeAsync(5000);
  await result;
});

it("reports a sample that cannot be loaded within five seconds", async () => {
  const fetchAudio = vi.fn((url) => String(url).includes("ready")
    ? new Promise(() => {}) : Promise.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }));
  const { voice } = await setup({ stored: "sets", fetchAudio });
  vi.useFakeTimers();
  document.dispatchEvent(new Event("click"));
  const result = expect(voice.playVoiceSample()).rejects.toThrow("5 Sekunden");
  await vi.advanceTimersByTimeAsync(5000);
  await result;
});

it("prefetches saved voice files before a context exists", async () => {
  const { voice, contexts, fetchMock } = await setup({ stored: "sets" });
  voice.preloadVoice();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(11));
  expect(contexts).toHaveLength(0);
});

it("replaces a playing phase clip with the next one after one second", async () => {
  const { voice, contexts, started, stopSource } = await setup({ stored: "tempo" });
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  document.dispatchEvent(new Event("touchend"));
  await vi.waitFor(() => expect(contexts[0].decodeAudioData).toHaveBeenCalledTimes(11));
  await voice.playVoice("move");
  now.mockReturnValue(1000);
  await voice.playVoice("lower");
  expect(started.filter((buffer) => buffer?.decoded)).toHaveLength(2);
  expect(stopSource).toHaveBeenCalledOnce();
});

it("has a manifest entry and master for every voice clip", () => {
  const source = readFileSync("src/audio/voice.js", "utf8");
  const names = [...source.matchAll(/import\("\.\.\/assets\/audio\/de\/([^"]+\.mp3)"\)/g)]
    .map((match) => match[1]);
  const manifest = JSON.parse(readFileSync("audio-masters/de-f4/manifest.json", "utf8"));
  expect(names).toContain("move.mp3");
  expect(names).toContain("lower.mp3");
  for (const [name, transcript] of [
    ["move.mp3", "Bewegen."], ["lower.mp3", "Ablassen."],
    ["concentric.mp3", "Heben."], ["eccentric.mp3", "Absenken."], ["hold.mp3", "Halten."],
  ]) {
    expect(manifest.clips.find((clip) => clip.file.endsWith(`/${name}`))?.transcript).toBe(transcript);
  }
  for (const name of names) {
    const entry = manifest.clips.find((clip) => clip.file === `../../src/assets/audio/de/${name}`);
    expect(entry, name).toBeDefined();
    expect(existsSync(`src/assets/audio/de/${name}`), name).toBe(true);
    expect(existsSync(`audio-masters/de-f4/${entry.master}`), name).toBe(true);
  }
});

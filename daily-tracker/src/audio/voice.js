const STORAGE_KEY = "metriccore.voice";
const clips = {
  ready: () => import("../assets/audio/de/ready.mp3"),
  "set-start": () => import("../assets/audio/de/set-start.mp3"),
  "set-complete": () => import("../assets/audio/de/set-complete.mp3"),
  "workout-complete": () => import("../assets/audio/de/workout-complete.mp3"),
  "rest-ten-seconds": () => import("../assets/audio/de/rest-ten-seconds.mp3"),
  "next-set": () => import("../assets/audio/de/next-set.mp3"),
  concentric: () => import("../assets/audio/de/concentric.mp3"),
  move: () => import("../assets/audio/de/move.mp3"),
  hold: () => import("../assets/audio/de/hold.mp3"),
  eccentric: () => import("../assets/audio/de/eccentric.mp3"),
  lower: () => import("../assets/audio/de/lower.mp3"),
};
const modes = ["off", "sets", "tempo"];
const files = new Map();
const buffers = new Map();
const decoding = new Map();
const stateListeners = new Set();
const closingContexts = new Set();
const voiceDisabled = new Error("Ansagen sind ausgeschaltet.");
let mode;
let context;
let recoveryTimer;
let unlockError;
let resumeAttempt = 0;
let modeVersion = 0;
let playing;
let generation = 0;

function report(error) {
  if (error === voiceDisabled) return;
  console.warn("Sprachausgabe nicht verfügbar:", error);
}

export function getVoiceMode() {
  if (mode !== undefined) return mode;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    mode = modes.includes(stored) ? stored : "off";
  } catch (error) {
    report(error);
    mode = "off";
  }
  return mode;
}

export function stopVoice() {
  generation++;
  if (!playing) return;
  const { source, gain, audio } = playing;
  playing = null;
  try {
    const now = audio.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.04);
    source.stop(now + 0.04);
  } catch (error) {
    report(error);
  }
}

function notifyState() {
  for (const listener of stateListeners) listener();
}

function setAudioSessionType(type) {
  try {
    if (navigator.audioSession) navigator.audioSession.type = type;
  } catch (error) {
    report(error);
  }
}

function closeContext(audio) {
  try {
    const closing = Promise.resolve(audio.close()).catch(report);
    closingContexts.add(closing);
    closing.then(() => closingContexts.delete(closing));
  } catch (error) {
    report(error);
  }
}

function loadFile(name) {
  if (!files.has(name)) {
    const promise = clips[name]().then(({ default: url }) => {
      if (getVoiceMode() === "off") throw voiceDisabled;
      return fetch(url);
    }).then((response) => {
      if (!response.ok) throw new Error(`Audiodatei: HTTP ${response.status}`);
      return response.arrayBuffer();
    });
    files.set(name, promise);
    promise.catch(() => { if (files.get(name) === promise) files.delete(name); });
  }
  return files.get(name);
}

function loadBuffer(name, audio) {
  if (buffers.has(name)) return Promise.resolve(buffers.get(name));
  if (decoding.get(name)?.audio === audio) return decoding.get(name).promise;
  const promise = loadFile(name).then((data) => audio.decodeAudioData(data.slice(0))).then((buffer) => {
    buffers.set(name, buffer);
    return buffer;
  });
  decoding.set(name, { audio, promise });
  const clear = () => { if (decoding.get(name)?.promise === promise) decoding.delete(name); };
  promise.then(clear, clear);
  return promise;
}

export function preloadVoice() {
  if (getVoiceMode() === "off") return;
  for (const name of Object.keys(clips)) {
    (context ? loadBuffer(name, context) : loadFile(name)).catch(report);
  }
}

export function unlockVoice() {
  if (getVoiceMode() === "off") return;
  unlockError = undefined;
  try {
    if (!context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error("Web Audio API wird nicht unterstützt");
      setAudioSessionType("playback");
      context = new AudioContext();
      const audio = context;
      audio.onstatechange = () => {
        if (context === audio && audio.state === "running") {
          clearTimeout(recoveryTimer);
          recoveryTimer = undefined;
        }
        notifyState();
      };
    }
    const audio = context;
    const source = audio.createBufferSource();
    source.buffer = audio.createBuffer(1, 1, audio.sampleRate);
    source.connect(audio.destination);
    source.start();
    const attempt = ++resumeAttempt;
    audio.resume().catch((error) => {
      report(error);
      if (context === audio && attempt === resumeAttempt && audio.state !== "running") {
        unlockError = error instanceof Error ? error : new Error(String(error));
        notifyState();
      }
    });
    if (audio.state !== "running" && recoveryTimer === undefined) {
      recoveryTimer = setTimeout(() => {
        recoveryTimer = undefined;
        if (context !== audio || audio.state === "running") return;
        if (playing?.audio === audio) stopVoice();
        context = undefined;
        notifyState();
        closeContext(audio);
      }, 1000);
    }
    notifyState();
    preloadVoice();
  } catch (error) {
    report(error);
    unlockError = error instanceof Error ? error : new Error(String(error));
    notifyState();
  }
}

export function setVoiceMode(value) {
  if (!modes.includes(value)) return;
  const previous = getVoiceMode();
  if (value !== previous) modeVersion++;
  const version = modeVersion;
  mode = value;
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch (error) {
    report(error);
  }
  stopVoice();
  if (value === "off" && previous !== "off") {
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    unlockError = undefined;
    resumeAttempt++;
    const audio = context;
    context = undefined;
    notifyState();
    if (audio) closeContext(audio);
    const restore = () => {
      if (modeVersion === version && getVoiceMode() === "off") setAudioSessionType("auto");
    };
    if (closingContexts.size) void Promise.all(closingContexts).then(restore);
    else restore();
  }
}

function startBuffer(audio, buffer) {
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = buffer;
  source.connect(gain);
  gain.connect(audio.destination);
  source.onended = () => { if (playing?.source === source) playing = null; };
  source.start();
  playing = { source, gain, audio };
}

function waitForAudio(audio, remaining) {
  if (audio.state === "running") return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (running) => {
      clearTimeout(timer);
      stateListeners.delete(check);
      resolve(running);
    };
    const check = () => {
      if (context !== audio) finish(false);
      else if (audio.state === "running") finish(true);
    };
    const timer = setTimeout(() => finish(false), Math.max(0, remaining));
    stateListeners.add(check);
    check();
  });
}

export async function playVoice(name, scheduledAt = performance.now()) {
  const audio = context;
  if (getVoiceMode() === "off" || document.hidden || !audio || !clips[name] ||
      performance.now() - scheduledAt > 300) return;
  stopVoice();
  const request = generation;
  try {
    const buffer = await loadBuffer(name, audio);
    const remaining = 300 - (performance.now() - scheduledAt);
    if (remaining < 0 || !await waitForAudio(audio, remaining)) return;
    if (request !== generation || getVoiceMode() === "off" || document.hidden ||
        context !== audio || audio.state !== "running" || performance.now() - scheduledAt > 300) return;
    startBuffer(audio, buffer);
  } catch (error) {
    report(error);
  }
}

export async function playVoiceSample() {
  if (getVoiceMode() === "off") throw new Error("Ansagen sind ausgeschaltet.");
  if (document.hidden) throw new Error("Die App ist nicht sichtbar.");
  stopVoice();
  const request = generation;
  let checkState;
  let timer;
  const running = new Promise((resolve, reject) => {
    checkState = () => {
      if (context?.state === "running") resolve(context);
      else if (unlockError) reject(unlockError);
    };
    stateListeners.add(checkState);
    checkState();
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Audio konnte innerhalb von 5 Sekunden nicht gestartet werden.")), 5000);
  });
  try {
    const audio = await Promise.race([running, timeout]);
    const buffer = await Promise.race([loadBuffer("ready", audio), timeout]);
    if (request !== generation || getVoiceMode() === "off" || document.hidden ||
        context !== audio || audio.state !== "running") {
      throw new Error("Die Hörprobe wurde unterbrochen.");
    }
    startBuffer(audio, buffer);
  } finally {
    clearTimeout(timer);
    stateListeners.delete(checkState);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopVoice(); });
  for (const event of ["touchend", "click", "keydown"]) {
    document.addEventListener(event, unlockVoice, true);
  }
}

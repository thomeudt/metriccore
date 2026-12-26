const STORAGE_KEY = "metriccore.voice";
const clips = {
  ready: () => import("../assets/audio/de/ready.mp3"),
  "set-start": () => import("../assets/audio/de/set-start.mp3"),
  "set-complete": () => import("../assets/audio/de/set-complete.mp3"),
  "workout-complete": () => import("../assets/audio/de/workout-complete.mp3"),
  "rest-ten-seconds": () => import("../assets/audio/de/rest-ten-seconds.mp3"),
  "next-set": () => import("../assets/audio/de/next-set.mp3"),
  concentric: () => import("../assets/audio/de/concentric.mp3"),
  hold: () => import("../assets/audio/de/hold.mp3"),
  eccentric: () => import("../assets/audio/de/eccentric.mp3"),
};
const modes = ["off", "sets", "tempo"];
let mode;
let context;
let resumePromise;
let playing;
let generation = 0;
const buffers = new Map();

function report(error) {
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
  if (!playing || !context) return;
  const { source, gain } = playing;
  playing = null;
  try {
    const now = context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.04);
    source.stop(now + 0.04);
  } catch (error) {
    report(error);
  }
}

export function unlockVoice() {
  if (getVoiceMode() === "off") return;
  try {
    if (!context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error("Web Audio API wird nicht unterstützt");
      context = new AudioContext();
      try {
        if (navigator.audioSession) navigator.audioSession.type = "ambient";
      } catch (error) {
        report(error);
      }
      for (const name of Object.keys(clips)) loadBuffer(name).catch(report);
    }
    if (context.state === "suspended" || context.state === "interrupted") {
      resumePromise = context.resume().catch(report);
    }
  } catch (error) {
    report(error);
  }
}

export function setVoiceMode(value) {
  if (!modes.includes(value)) return;
  const wasOff = getVoiceMode() === "off";
  mode = value;
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch (error) {
    report(error);
  }
  stopVoice();
  if (value !== "off" && wasOff) {
    unlockVoice();
    void playVoice("ready");
  }
}

async function loadBuffer(name) {
  if (!buffers.has(name)) {
    const promise = clips[name]().then(({ default: url }) => fetch(url)).then((response) => {
      if (!response.ok) throw new Error(`Audiodatei: HTTP ${response.status}`);
      return response.arrayBuffer();
    }).then((data) => context.decodeAudioData(data));
    buffers.set(name, promise);
    promise.catch(() => buffers.delete(name));
  }
  return buffers.get(name);
}

export async function playVoice(name, scheduledAt = performance.now()) {
  if (getVoiceMode() === "off" || document.hidden || !context || !clips[name] ||
      performance.now() - scheduledAt > 300) return;
  stopVoice();
  const request = generation;
  try {
    const [buffer] = await Promise.all([loadBuffer(name), resumePromise]);
    if (request !== generation || getVoiceMode() === "off" || document.hidden ||
        context.state !== "running" || performance.now() - scheduledAt > 300) return;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(context.destination);
    playing = { source, gain };
    source.onended = () => { if (playing?.source === source) playing = null; };
    source.start();
  } catch (error) {
    report(error);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopVoice(); });
  document.addEventListener("pointerdown", unlockVoice);
  document.addEventListener("keydown", unlockVoice);
}

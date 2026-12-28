import React, { useEffect, useMemo, useRef, useState } from "react";
import { exercises } from "./exercises.js";
import { findExercise } from "./exerciseIndex.js";
import MovementFigure from "./MovementFigure.jsx";
import { parseTempo } from "./tempo.js";
import { useTempoPlayback } from "./useTempoPlayback.js";
import { useScreenWakeLock } from "./useScreenWakeLock.js";
import SetInputFields from "../components/SetInputFields.jsx";
import { getVoiceMode, playVoice, playVoiceSample, preloadVoice, setVoiceMode, stopVoice, unlockVoice } from "../audio/voice.js";

const PREPARATION_MS = 3000;
const display = (value) => value == null || value === "" || value === "N/A" ? "Nicht angegeben" : String(value);
const phaseCues = {
  lift: {
    concentric: { label: "Heben", clip: "concentric" },
    eccentric: { label: "Absenken", clip: "eccentric" },
  },
  default: {
    concentric: { label: "Bewegen", clip: "move" },
    eccentric: { label: "Ablassen", clip: "lower" },
  },
  hold: { label: "Halten", clip: "hold" },
};

function phaseCue(phase, voiceCues) {
  const cue = phase === "target" || phase === "start"
    ? phaseCues.hold : phaseCues[voiceCues === "lift" ? "lift" : "default"][phase];
  return voiceCues === "static" ? { ...cue, clip: null } : cue;
}

function announceCue(clip, elapsedSinceCue) {
  void playVoice(clip, performance.now() - elapsedSinceCue);
}

export default function ActiveSetView({ id, name, tempo: inputTempo, prescription, startImmediately, alreadyRecorded, draft, onDraftChange, busy, saveError, draftWarning, onClose, onComplete, canComplete }) {
  const exercise = exercises.find((item) => item.id === id && item.review.status === "approved");
  const guidedTempo = findExercise({ id, name }, true)?.guidedTempo !== false;
  const tempo = useMemo(() => parseTempo(inputTempo), [inputTempo]);
  const [voiceMode, changeVoiceMode] = useState(getVoiceMode);
  const [voiceStatus, setVoiceStatus] = useState("");
  const sampleRef = useRef(0);
  const playback = useTempoPlayback(tempo, {
    autoplay: startImmediately && guidedTempo, preparationMs: PREPARATION_MS,
    onProgress: (from, current) => {
      if (voiceMode !== "off" && from < -1200 && current >= -1200) {
        announceCue("set-start", current + 1200);
      }
    },
    onEvents: (events, current) => {
      if (!guidedTempo || voiceMode !== "tempo") return;
      for (const event of events) {
        if (event.type !== "phase-transition" || event.atMs === 0) continue;
        const { clip } = phaseCue(event.phase, exercise?.voiceCues);
        if (clip) announceCue(clip, current - event.atMs);
      }
    },
  });
  const [showAnimation, setShowAnimation] = useState(() => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const closeRef = useRef(null);
  useScreenWakeLock(playback.playing);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    if (voiceMode !== "off") preloadVoice();
  }, [voiceMode]);
  useEffect(() => () => { sampleRef.current++; }, []);

  async function testVoice() {
    const request = ++sampleRef.current;
    setVoiceStatus("Wird geladen");
    try {
      await playVoiceSample();
      if (request === sampleRef.current) setVoiceStatus("Abgespielt");
    } catch (error) {
      if (request === sampleRef.current) setVoiceStatus(error instanceof Error ? error.message : String(error));
    }
  }

  const progress = playback.preparing ? 1 + playback.elapsed / PREPARATION_MS : playback.phaseProgress;
  const { label } = phaseCue(playback.phase, exercise?.voiceCues);
  const phaseLabel = playback.preparing ? "Vorbereitung" : label;
  return (
    <div className="active-set">
      <header className="movement-header">
        <div><h2 id="movement-title">{name}</h2><strong>Aktiver Satz</strong></div>
        <button ref={closeRef} type="button" className="secondary" onClick={onClose}>Zurück zum Satz</button>
      </header>
      <p id="movement-description" className="quiet">{guidedTempo
        ? "Tempoanleitung · Wiederholungen manuell erfassen"
        : "Keine geführte Tempoanleitung für diese Übung · Wiederholungen manuell erfassen"}</p>
      {saveError && <p className="notice is-error" role="alert">{saveError}</p>}
      {draftWarning && <p className="notice is-error" role="alert">{draftWarning}</p>}
      <div className="field">
        <span id="voice-label">Ansagen</span>
        <div className="segmented" role="group" aria-labelledby="voice-label">
          {[["off", "Aus"], ["sets", "Satz und Pause"], ["tempo", "Mit Tempo"]].map(([value, label]) =>
            <button key={value} type="button" aria-pressed={voiceMode === value} onClickCapture={() => {
              if (value === voiceMode) return;
              changeVoiceMode(value);
              setVoiceMode(value);
              if (value === "off") {
                sampleRef.current++;
                setVoiceStatus("");
              } else {
                unlockVoice();
                if (voiceMode === "off") void testVoice();
              }
            }}>{label}</button>)}
        </div>
        {voiceMode !== "off" && voiceStatus && <span role="status">{voiceStatus}</span>}
      </div>
      <div className={`active-set-main${exercise && showAnimation ? " has-figure" : ""}`}>
        {exercise && showAnimation ? (
          <div className="movement-figure"><MovementFigure exercise={exercise} position={playback.preparing ? 0 : playback.position} /></div>
        ) : null}
        {guidedTempo && <div className="active-phase">
          <span>{playback.preparing ? "Vorbereitung" : "Aktuelle Phase"}</span>
          <strong>{playback.preparing ? playback.preparationSeconds : label}</strong>
          <progress aria-label={`Fortschritt: ${phaseLabel}`} value={progress} max="1" />
          {!playback.preparing && playback.holdDurationMs > 0 && <span>Halten: {playback.holdDurationMs / 1000} s</span>}
        </div>}
        {draft && <SetInputFields draft={draft} onChange={onDraftChange} disabled={busy} />}
        {exercise && <button type="button" className="text-button" onClick={() => setShowAnimation((value) => !value)}>
          {showAnimation ? "Animation ausblenden" : "Animation anzeigen"}
        </button>}
        {guidedTempo && <p>{!tempo.fallback ? <>Tempo: {tempo.displayLabel}</> : typeof inputTempo === "string" && inputTempo.trim()
          ? <>Im Plan: {inputTempo}. Geführter Takt: {tempo.displayLabel}</>
          : <>Kein Tempo im Plan. Geführter Takt: {tempo.displayLabel}</>}
          {" "}· <strong>Wiederholung:</strong> {playback.preparing ? "–" : playback.guidedRepetition}</p>}
        {alreadyRecorded && <p>„Satz fertig“ aktualisiert den bereits erfassten Satz.</p>}
        <dl className="active-prescription">
          <div><dt>Wdh. (Plan)</dt><dd>{display(prescription.reps)}</dd></div>
          <div><dt>Last (Plan)</dt><dd>{display(prescription.load)}</dd></div>
          <div><dt>RIR (Plan/Eintrag)</dt><dd>{display(prescription.rir)}</dd></div>
          {prescription.rest != null && <div><dt>Pause (Plan)</dt><dd>{display(prescription.rest)}</dd></div>}
        </dl>
      </div>
      <div className="active-actions">
        {guidedTempo && <button type="button" className="secondary" onClick={() => {
          if (playback.playing) {
            playback.pause();
            stopVoice();
          } else {
            unlockVoice();
            if (playback.elapsed === -PREPARATION_MS) void playVoice("ready");
            playback.play();
          }
        }}>
          {playback.playing ? "Pause" : playback.elapsed === -PREPARATION_MS ? "Starten" : "Fortsetzen"}
        </button>}
        <button type="button" className="secondary" onClick={onClose}>Anleitung stoppen</button>
        <button type="button" className="gym-action" onClick={onComplete} disabled={!canComplete}>Satz fertig</button>
        {!canComplete && <span>{busy ? "Speichern läuft …" : draft ? "Eingaben prüfen." : "Zum Erfassen der Werte zurück zum Satz."}</span>}
      </div>
    </div>
  );
}

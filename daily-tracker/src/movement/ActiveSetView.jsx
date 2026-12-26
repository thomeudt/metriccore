import React, { useEffect, useMemo, useRef, useState } from "react";
import { exercises } from "./exercises.js";
import MovementFigure from "./MovementFigure.jsx";
import { parseTempo } from "./tempo.js";
import { useTempoPlayback } from "./useTempoPlayback.js";
import { useScreenWakeLock } from "./useScreenWakeLock.js";
import SetInputFields from "../components/SetInputFields.jsx";

const PREPARATION_MS = 3000;
const display = (value) => value == null || value === "" || value === "N/A" ? "Nicht angegeben" : String(value);

export default function ActiveSetView({ id, name, tempo: inputTempo, prescription, startImmediately, alreadyRecorded, draft, onDraftChange, busy, saveError, draftWarning, onClose, onComplete, canComplete }) {
  const exercise = exercises.find((item) => item.id === id && item.review.status === "approved");
  const tempo = useMemo(() => parseTempo(inputTempo), [inputTempo]);
  const playback = useTempoPlayback(tempo, { autoplay: startImmediately, preparationMs: PREPARATION_MS });
  const [showAnimation, setShowAnimation] = useState(() => !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const closeRef = useRef(null);
  useScreenWakeLock(playback.playing);
  useEffect(() => { closeRef.current?.focus(); }, []);

  const progress = playback.preparing ? 1 + playback.elapsed / PREPARATION_MS : playback.phaseProgress;
  const phaseLabel = playback.preparing ? "Vorbereitung" : playback.phaseLabel;
  return (
    <div className="active-set">
      <header className="movement-header">
        <div><h2 id="movement-title">{name}</h2><strong>Aktiver Satz</strong></div>
        <button ref={closeRef} type="button" className="secondary" onClick={onClose}>Zurück zum Satz</button>
      </header>
      <p id="movement-description" className="quiet">Tempoanleitung · Wiederholungen manuell erfassen</p>
      {saveError && <p className="notice is-error" role="alert">{saveError}</p>}
      {draftWarning && <p className="notice is-error" role="alert">{draftWarning}</p>}
      <div className={`active-set-main${exercise && showAnimation ? " has-figure" : ""}`}>
        {exercise && showAnimation ? (
          <div className="movement-figure"><MovementFigure exercise={exercise} position={playback.preparing ? 0 : playback.position} /></div>
        ) : null}
        <div className="active-phase">
          <span>{playback.preparing ? "Vorbereitung" : "Aktuelle Phase"}</span>
          <strong>{playback.preparing ? playback.preparationSeconds : playback.phaseLabel}</strong>
          <progress aria-label={`Fortschritt: ${phaseLabel}`} value={progress} max="1" />
          {!playback.preparing && playback.holdDurationMs > 0 && <span>Halten: {playback.holdDurationMs / 1000} s</span>}
        </div>
        {draft && <SetInputFields draft={draft} onChange={onDraftChange} disabled={busy} />}
        {exercise && <button type="button" className="text-button" onClick={() => setShowAnimation((value) => !value)}>
          {showAnimation ? "Animation ausblenden" : "Animation anzeigen"}
        </button>}
        <p><strong>{tempo.fallback ? "Beispieltempo" : "Tempo"}:</strong> {tempo.label} · <strong>Geführter Takt:</strong> {playback.preparing ? "–" : playback.guidedRepetition}</p>
        {alreadyRecorded && <p>„Satz fertig“ aktualisiert den bereits erfassten Satz.</p>}
        <dl className="active-prescription">
          <div><dt>Wdh. (Plan)</dt><dd>{display(prescription.reps)}</dd></div>
          <div><dt>Last (Plan)</dt><dd>{display(prescription.load)}</dd></div>
          <div><dt>RIR (Plan/Eintrag)</dt><dd>{display(prescription.rir)}</dd></div>
          {prescription.rest != null && <div><dt>Pause (Plan)</dt><dd>{display(prescription.rest)}</dd></div>}
        </dl>
      </div>
      <div className="active-actions">
        <button type="button" className="secondary" onClick={playback.playing ? playback.pause : playback.play}>
          {playback.playing ? "Pause" : playback.elapsed === -PREPARATION_MS ? "Starten" : "Fortsetzen"}
        </button>
        <button type="button" className="secondary" onClick={onClose}>Anleitung stoppen</button>
        <button type="button" className="gym-action" onClick={onComplete} disabled={!canComplete}>Satz fertig</button>
        {!canComplete && <span>{busy ? "Speichern läuft …" : draft ? "Wiederholungen und Gewicht eingeben." : "Zum Erfassen der Werte zurück zum Satz."}</span>}
      </div>
    </div>
  );
}

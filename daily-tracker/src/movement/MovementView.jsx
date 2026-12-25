import React, { useEffect, useMemo, useRef } from "react";
import { exercises } from "./exercises.js";
import { parseTempo } from "./tempo.js";
import { useTempoPlayback } from "./useTempoPlayback.js";
import MovementFigure from "./MovementFigure.jsx";

export default function MovementView({ id, tempo: inputTempo, onClose }) {
  const exercise = exercises.find((item) => item.id === id);
  const tempo = useMemo(() => parseTempo(inputTempo), [inputTempo]);
  const playback = useTempoPlayback(tempo, {
    autoplay: !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  });
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return (
    <>
        <header className="movement-header">
          <div>
            <h2 id="movement-title">{exercise.name}</h2>
            {exercise.review.status === "draft" && <strong className="movement-draft">Entwurf – nicht geprüft</strong>}
          </div>
          <button ref={closeRef} type="button" className="secondary" onClick={onClose}>Zurück zum Satz</button>
        </header>
        <div className="movement-content">
          <div className="movement-figure"><MovementFigure exercise={exercise} position={playback.position} /></div>
          <div className="movement-info">
            <p id="movement-description">{exercise.description}</p>
            <p><strong>Zielmuskel:</strong> {exercise.targetMuscles}</p>
            {exercise.shownWith && <p><strong>Dargestellt mit:</strong> {exercise.shownWith}</p>}
            <h3>Hinweise</h3>
            <ul>{exercise.cues.map((cue) => <li key={cue}>{cue}</li>)}</ul>
            {exercise.review.status === "draft" && exercise.openPoints?.length > 0 && <details>
              <summary>Offene Prüfpunkte</summary>
              <ul>{exercise.openPoints.map((point) => <li key={point}>{point}</li>)}</ul>
            </details>}
            <p><strong>{tempo.fallback ? "Beispieltempo" : "Tempo"}:</strong> {tempo.label} <span className="quiet">(exzentrisch · Start halten · konzentrisch · Ziel halten; X = 1 s)</span></p>
            <div className="movement-timeline" aria-label="Tempo-Phasen">
              {tempo.phases.map((item) => <span key={item.key} className={playback.phase === item.key ? "is-current" : ""} style={{ flexGrow: item.seconds }}>{item.label} {item.seconds}s</span>)}
            </div>
            <label htmlFor="movement-progress">Bewegungsablauf</label>
            <input id="movement-progress" type="range" min="0" max="1000" value={Math.round(playback.cycleProgress * 1000)}
              onChange={(event) => playback.seek(Number(event.target.value) / 1000 * tempo.total * 1000)} />
            <button type="button" className="secondary movement-play" onClick={playback.playing ? playback.pause : playback.play}>
              {playback.playing ? "Pause" : "Abspielen"}
            </button>
          </div>
        </div>
    </>
  );
}

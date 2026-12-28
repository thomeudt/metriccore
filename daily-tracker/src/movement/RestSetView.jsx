import React, { Suspense, lazy, useEffect, useRef, useState } from "react";

const MovementPreview = lazy(() => import("./MovementPreview.jsx"));

function time(seconds) {
  const value = Math.max(0, seconds);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export default function RestSetView({ rest, next, busy, saveError, draftWarning, onExtend, onNext, onUndo, onClose }) {
  const [now, setNow] = useState(() => Date.now());
  const closeRef = useRef(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - rest.since) / 1000));
  const remaining = rest.seconds == null ? null : Math.max(0, Math.ceil(rest.seconds - (now - rest.since) / 1000));
  return <div className="active-set">
    <header className="movement-header">
      <div><h2 id="movement-title">Satzpause</h2><strong>{next.isNewExercise ? "Nächste Übung" : "Nächster Satz"}</strong></div>
      <button ref={closeRef} type="button" className="secondary" onClick={onClose}>Zurück zum Satz</button>
    </header>
    <p id="movement-description" role="timer">{remaining == null ? `Pause ${time(elapsed)}` : `Noch ${time(remaining)}`}</p>
    {saveError && <p className="notice is-error" role="alert">{saveError}</p>}
    {draftWarning && <p className="notice is-error" role="alert">{draftWarning}</p>}
    <div className={next.isNewExercise ? "rest-next-exercise" : undefined}>
      {next.isNewExercise && next.imageId && <div className="rest-next-image" aria-hidden="true">
        <Suspense fallback={null}><MovementPreview id={next.imageId} /></Suspense>
      </div>}
      <p><strong>{next.name}</strong> · {next.load === "" || next.load == null ? "Gewicht offen" : `${next.load} kg`}
        {" · "}{next.reps === "" || next.reps == null ? "Wiederholungen offen" : `${next.reps} Wdh.`}</p>
    </div>
    <div className="active-actions">
      <button type="button" className="secondary" disabled={rest.seconds == null} onClick={onExtend}>+30 s</button>
      <button type="button" className="secondary" disabled={busy} onClick={onUndo}>Rückgängig</button>
      <button type="button" className="gym-action" disabled={busy || Boolean(saveError)} onClick={onNext}>Weiter</button>
    </div>
  </div>;
}

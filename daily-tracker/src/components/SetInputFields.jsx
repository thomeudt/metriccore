import React from "react";
import Stepper from "./Stepper.jsx";

export default function SetInputFields({ draft, onChange, disabled = false }) {
  const loadStep = Number(draft.load) < 20 ? 0.5 : 2.5;
  return <>
    <Stepper label="Gewicht" unit="Kilogramm" value={draft.load} step={loadStep} inputStep="any"
      disabled={disabled} onChange={(load) => onChange({ load })} />
    <Stepper label="Wiederholungen" unit="Wiederholungen" value={draft.reps} step={1}
      disabled={disabled} onChange={(reps) => onChange({ reps })} />
    <div className="field" role="group" aria-label="Wiederholungen in Reserve">
      <span>Wiederholungen in Reserve</span>
      <div className="segmented">
        {[0, 1, 2, 3, 4].map((n) => (
          <button key={n} type="button" className="segment" disabled={disabled}
            aria-pressed={draft.RIR != null && (n === 4 ? draft.RIR >= 4 : Math.floor(draft.RIR) === n)}
            onClick={() => onChange({ RIR: n })}>{n === 4 ? "4+" : n}</button>
        ))}
      </div>
    </div>
  </>;
}

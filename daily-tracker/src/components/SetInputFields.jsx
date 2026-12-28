import React from "react";
import Stepper from "./Stepper.jsx";
import { fmtNum, toNumber } from "../helpers/format.js";

export default function SetInputFields({ draft, onChange, disabled = false }) {
  const loadStep = Number(draft.load) < 20 ? 0.5 : 2.5;
  const rir = toNumber(draft.RIR);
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
            aria-pressed={rir !== null && (n === 4 ? rir >= 4 : rir === n)}
            onClick={() => onChange({ RIR: n === 4 && rir >= 4 ? rir : n })}>{n === 4 ? "4+" : n}</button>
        ))}
      </div>
      {rir !== null && (rir > 4 || !Number.isInteger(rir)) && <span className="quiet">RIR: {fmtNum(rir, 20)}</span>}
    </div>
  </>;
}

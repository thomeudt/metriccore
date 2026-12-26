import React from "react";

export default function Stepper({ label, unit, value, onChange, step = 1, inputStep = step, min = 0, disabled = false }) {
  const current = Number(value) || 0;
  const move = (delta) => onChange(Math.max(min, Math.round((current + delta) * 100) / 100));
  return (
    <div className="stepper">
      <button type="button" className="stepper-btn" aria-label={`${label} verringern`} disabled={disabled} onClick={() => move(-step)}>−</button>
      <label className="stepper-value">
        <input
          type="number"
          inputMode="decimal"
          step={inputStep}
          min={min}
          value={value ?? ""}
          placeholder="–"
          onChange={(e) => onChange(e.target.value === "" ? "" : e.target.valueAsNumber)}
          onFocus={(e) => e.target.select()}
          aria-label={label}
          disabled={disabled}
        />
        <span aria-hidden="true">{unit}</span>
      </label>
      <button type="button" className="stepper-btn is-plus" aria-label={`${label} erhöhen`} disabled={disabled} onClick={() => move(step)}>+</button>
    </div>
  );
}

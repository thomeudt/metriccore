import React from "react";

const fields = [
  ["RPE (0-10)", ["RPE"], 0.5],
  ["Achilles (0-10)", ["feels", "achilles_0_10"], 1],
  ["Knie (0-10)", ["feels", "knee_0_10"], 1],
  ["Schulter (0-10)", ["feels", "shoulder_0_10"], 1],
];

export default function GymFeedbackFields({ values, onChange, explicitValues = false }) {
  const feels = values?.feels;
  const validFeels = feels == null || (typeof feels === "object" && !Array.isArray(feels));
  return <>
    <div className="form-grid" style={{ marginTop: "12px" }}>
      {fields.map(([label, path, step]) => {
        const value = path.length === 1 ? values?.[path[0]] : validFeels ? feels?.[path[1]] : undefined;
        const compatible = (!explicitValues || path.length === 1 || validFeels) &&
          (!explicitValues || value == null || (typeof value === "number" && Number.isFinite(value)));
        return compatible ? <div className="form-group" key={label}>
          <label>{label}
            <input type="number" inputMode="decimal" min="0" max="10" step={step} value={value ?? ""}
              onChange={(event) => onChange(path, explicitValues && event.target.value === ""
                ? null : step === 1 ? parseInt(event.target.value || 0, 10) : parseFloat(event.target.value || 0))} />
          </label>
        </div> : <p className="notice is-error" role="alert" key={label}>{label}: Gespeichertes Format kann nicht bearbeitet werden.</p>;
      })}
    </div>
    {!explicitValues || values?.pump_notes == null || typeof values.pump_notes === "string" ? (
      <div className="form-group" style={{ marginTop: "8px" }}>
        <label>Notizen zum Pump und zur Einheit
          <textarea rows="2" value={values?.pump_notes ?? ""} onChange={(event) => onChange(["pump_notes"], event.target.value)} />
        </label>
      </div>
    ) : <p className="notice is-error" role="alert">Pumpnotiz: Gespeichertes Format kann nicht bearbeitet werden.</p>}
  </>;
}

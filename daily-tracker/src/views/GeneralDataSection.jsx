// src/GeneralDataSection.jsx
import React from "react";
import ChoiceField from "../components/ChoiceField.jsx";

function GeneralDataSection({ dailyActuals, onNestedChange }) {
  const check = dailyActuals.morning_check ?? {};
  return (
    <section className="form-section">
      <h2>Morgenwerte</h2>
      <div className="form-grid">
        <div className="form-group">
          <label>Schlaf (h)</label>
          <input
            type="number" inputMode="decimal"
            step="0.25"
            value={dailyActuals.sleep_h ?? ""}
            onChange={(e) =>
              onNestedChange(["sleep_h"], e.target.value === "" ? undefined : e.target.valueAsNumber)
            }
          />
        </div>
        <div className="form-group">
          <label>Körpergewicht (kg)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={dailyActuals.morning_weight_kg ?? ""}
            onChange={(e) =>
              onNestedChange(
                ["morning_weight_kg"],
                e.target.value === "" ? undefined : e.target.valueAsNumber
              )
            }
          />
        </div>
        <ChoiceField label="Energie" options={["fit", "mittel", "müde"]} value={check.energy} onChange={(v) => onNestedChange(["morning_check", "energy"], v)} />
        <ChoiceField label="Muskelkater" options={["keiner", "leicht", "stark"]} value={check.soreness} onChange={(v) => onNestedChange(["morning_check", "soreness"], v)} />
        <ChoiceField label="Beschwerden" options={["keine"]} value={check.discomfort} onChange={(v) => onNestedChange(["morning_check", "discomfort"], v)} />
        <ChoiceField label="Stress" options={["grün", "gelb", "rot"]} allowText={false} value={dailyActuals.stress} onChange={(v) => onNestedChange(["stress"], v)} />
        <div className="form-group">
          <label>Notizen zum Tag</label>
          <textarea
            rows="2"
            value={dailyActuals.day_notes}
            onChange={(e) => onNestedChange(["day_notes"], e.target.value)}
          />
        </div>
      </div>
      <details className="more">
        <summary>Körperanalyse und Datum</summary>
        <div className="form-grid">
        <div className="form-group">
          <label>Körperfett % (BIA)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={dailyActuals.bia_body_fat_percent}
            onChange={(e) =>
              onNestedChange(
                ["bia_body_fat_percent"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Muskelmasse % (BIA)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={dailyActuals.bia_muscle_mass_percent}
            onChange={(e) =>
              onNestedChange(
                ["bia_muscle_mass_percent"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Wasser % (BIA)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={dailyActuals.bia_water_percent}
            onChange={(e) =>
              onNestedChange(
                ["bia_water_percent"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Knochenmasse kg (BIA)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={dailyActuals.bia_bone_kg}
            onChange={(e) =>
              onNestedChange(
                ["bia_bone_kg"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
          <div className="form-group">
            <label htmlFor="entry-date">Datum des Eintrags</label>
            {/* Erst beim Verlassen uebernehmen, sonst wuerden Zwischenwerte gespeichert */}
            <input
              id="entry-date"
              key={dailyActuals.date}
              type="date"
              defaultValue={dailyActuals.date}
              onBlur={(e) => { if (e.target.value && e.target.value !== dailyActuals.date) onNestedChange(["date"], e.target.value); }}
            />
          </div>
        </div>
      </details>
    </section>
  );
}

export default GeneralDataSection;

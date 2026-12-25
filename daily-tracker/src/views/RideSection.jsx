// src/RideSection.jsx
import React from "react";
import Stepper from "../components/Stepper.jsx";

const RPE_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function RideSection({ ride, onNestedChange }) {
  if (!ride) return null;

  // Wer Fahrtwerte eintraegt, ist gefahren
  function record(path, value) {
    onNestedChange(path, value);
    if (!ride.done && Number(value) > 0) onNestedChange(["ride", "done"], true);
  }

  return (
    <section className="form-section">
      <h2>Rad</h2>
      <div className="form-grid">
        <div className="form-group">
          <label>Fahrt absolviert?</label>
          <select
            value={ride.done}
            onChange={(e) =>
              onNestedChange(["ride", "done"], e.target.value === "true")
            }
          >
            <option value={true}>Ja</option>
            <option value={false}>Nein</option>
          </select>
        </div>

        <div className="form-group">
          <label>Art der Fahrt</label>
          <input
            type="text"
            value={ride.type || ""}
            onChange={(e) =>
              onNestedChange(["ride", "type"], e.target.value)
            }
          />
        </div>

        <div className="form-group span-all">
          <span className="group-label">Dauer (min)</span>
          <Stepper
            label="Dauer"
            unit="Minuten"
            step={5}
            inputStep={1}
            value={ride.duration_min}
            onChange={(min) => record(["ride", "duration_min"], Math.round(Number(min) || 0))}
          />
        </div>
        <div className="form-group">
          <label>NP (W)</label>
          <input
            type="number" inputMode="decimal"
            value={ride.NP_W}
            onChange={(e) =>
              record(
                ["ride", "NP_W"],
                parseInt(e.target.value || 0, 10)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Distanz (km)</label>
          <input
            type="number" inputMode="decimal"
            step="0.1"
            value={ride.distance_km}
            onChange={(e) =>
              record(
                ["ride", "distance_km"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Puls im Mittel</label>
          <input
            type="number" inputMode="decimal"
            value={ride.avg_HR}
            onChange={(e) =>
              record(
                ["ride", "avg_HR"],
                parseInt(e.target.value, 10)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Pulsdrift (%)</label>
          <input
            type="number"
            step="0.1"
            value={ride.HR_drift_pct}
            onChange={(e) =>
              record(
                ["ride", "HR_drift_pct"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group span-all" role="group" aria-label="Anstrengung (RPE)">
          <span className="group-label">Anstrengung (RPE)</span>
          <div className="segmented is-ten">
            {RPE_OPTIONS.map((n) => (
              <button key={n} type="button" aria-label={`RPE ${n}`} aria-pressed={Number(ride.RPE) === n} onClick={() => record(["ride", "RPE"], n)}>{n}</button>
            ))}
          </div>
        </div>
        <div className="form-group span-all">
          <label>Notizen zur Fahrt</label>
          <textarea
            rows="2"
            value={ride.notes}
            onChange={(e) =>
              onNestedChange(["ride", "notes"], e.target.value)
            }
          />
        </div>
      </div>
    </section>
  );
}

export default RideSection;

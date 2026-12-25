// src/GymSection.jsx
import React from "react";
import SetLogger from "../components/SetLogger.jsx";

function GymSection({ gym, date, history, onNestedChange, onActualsChange, onSetSaved, onClose, restSince, onRestStart, getJson, postJson, putJson }) {
  if (!gym) return null;

  return (
    <section className="form-section">
      <h2>Gym</h2>
      <SetLogger gym={gym} date={date} history={history} onNestedChange={onNestedChange} onActualsChange={onActualsChange} onSetSaved={onSetSaved} onClose={onClose} restSince={restSince} onRestStart={onRestStart} getJson={getJson} postJson={postJson} putJson={putJson} />

      <h3>Einheit</h3>
      <div className="form-grid">
        <div className="form-group">
          <label>Gym-Einheit absolviert?</label>
          <select
            value={gym.done}
            onChange={(e) =>
              onNestedChange(["gym", "done"], e.target.value === "true")
            }
          >
            <option value={true}>Ja</option>
            <option value={false}>Nein</option>
          </select>
        </div>
        <div className="form-group">
          <label>Einheit</label>
          <input
            type="text"
            value={gym.session_type}
            onChange={(e) =>
              onNestedChange(["gym", "session_type"], e.target.value)
            }
          />
        </div>

        {/* Volumen nur anzeigen, wird im Backend berechnet */}
        <div className="form-group">
          <label>Volumen (kg)</label>
          <input
            type="number" inputMode="decimal"
            step="1"
            value={gym.volume_kg ?? 0}
            readOnly
          />
          <small>Wird beim Speichern aus den Sätzen berechnet.</small>
        </div>
      </div>

      <details className="more">
        <summary>Alle Sätze als Tabelle bearbeiten</summary>
      <div className="gym-sets-table">
        <table>
          <thead>
            <tr>
              <th>Übung</th>
              <th>Wdh. geplant</th>
              <th>Last geplant</th>
              <th>Wdh.</th>
              <th>Last (kg)</th>
              <th>RIR</th>
              <th>Tempo</th>
            </tr>
          </thead>
          <tbody>
            {gym.sets.map((set, index) => (
              <tr key={index}>
                <td data-label="Übung">{set.exercise}</td>
                <td data-label="Wdh. geplant">{set.planned_reps}</td>
                <td data-label="Last geplant">{set.planned_load}</td>
                <td data-label="Wdh.">
                  <input
                    type="number" inputMode="decimal"
                    value={set.reps}
                    onChange={(e) =>
                      onActualsChange(
                        "gym",
                        "sets",
                        {
                          reps:
                            e.target.value === ""
                              ? ""
                              : parseInt(e.target.value, 10),
                        },
                        index
                      )
                    }
                  />
                </td>
                <td data-label="Last (kg)">
                  <input
                    type="number" inputMode="decimal"
                    step="0.5"
                    value={set.load}
                    onChange={(e) =>
                      onActualsChange(
                        "gym",
                        "sets",
                        {
                          load:
                            e.target.value === ""
                              ? ""
                              : parseFloat(e.target.value),
                        },
                        index
                      )
                    }
                  />
                </td>
                <td data-label="RIR">
                  <input
                    type="number" inputMode="decimal"
                    step="0.5"
                    value={set.RIR}
                    onChange={(e) =>
                      onActualsChange(
                        "gym",
                        "sets",
                        {
                          RIR:
                            e.target.value === ""
                              ? ""
                              : parseFloat(e.target.value),
                        },
                        index
                      )
                    }
                  />
                </td>
                <td data-label="Tempo">
                  <input
                    type="text"
                    value={set.tempo}
                    onChange={(e) =>
                      onActualsChange(
                        "gym",
                        "sets",
                        { tempo: e.target.value },
                        index
                      )
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </details>

      <div className="form-grid" style={{ marginTop: "12px" }}>
        <div className="form-group">
          <label>RPE (0-10)</label>
          <input
            type="number" inputMode="decimal"
            min="0"
            max="10"
            step="0.5"
            value={gym.RPE}
            onChange={(e) =>
              onNestedChange(["gym", "RPE"], parseFloat(e.target.value || 0))
            }
          />
        </div>
        <div className="form-group">
          <label>Achilles (0-10)</label>
          <input
            type="number" inputMode="decimal"
            min="0"
            max="10"
            step="1"
            value={gym.feels.achilles_0_10}
            onChange={(e) =>
              onNestedChange(
                ["gym", "feels", "achilles_0_10"],
                parseInt(e.target.value || 0, 10)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Knie (0-10)</label>
          <input
            type="number" inputMode="decimal"
            min="0"
            max="10"
            step="1"
            value={gym.feels.knee_0_10}
            onChange={(e) =>
              onNestedChange(
                ["gym", "feels", "knee_0_10"],
                parseInt(e.target.value || 0, 10)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Schulter (0-10)</label>
          <input
            type="number" inputMode="decimal"
            min="0"
            max="10"
            step="1"
            value={gym.feels.shoulder_0_10}
            onChange={(e) =>
              onNestedChange(
                ["gym", "feels", "shoulder_0_10"],
                parseInt(e.target.value || 0, 10)
              )
            }
          />
        </div>
      </div>

      <div className="form-group" style={{ marginTop: "8px" }}>
        <label>Notizen zum Pump und zur Einheit</label>
        <textarea
          rows="2"
          value={gym.pump_notes}
          onChange={(e) =>
            onNestedChange(["gym", "pump_notes"], e.target.value)
          }
        />
      </div>
    </section>
  );
}

export default GymSection;

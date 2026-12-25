// src/GymSection.jsx
import React from "react";
import SetLogger from "../components/SetLogger.jsx";
import GymFeedbackFields from "../components/GymFeedbackFields.jsx";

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

      <GymFeedbackFields values={gym} onChange={(path, value) => onNestedChange(["gym", ...path], value)} />
    </section>
  );
}

export default GymSection;

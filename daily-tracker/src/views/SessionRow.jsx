// src/SessionRow.jsx
import React from "react";
import SessionDetail from "./SessionDetail.jsx";

// Hilfsfunktion bleibt hier, da sie nur von dieser Komponente gebraucht wird
const calculateGymVolume = (gymData) => {
  if (!gymData || !gymData.sets || gymData.sets.length === 0) return 0;
  const volume = gymData.sets.reduce(
    (total, set) => total + (set.reps || 0) * (set.load || 0),
    0
  );
  return volume.toFixed(0);
};

function SessionRow({ entry, isExpanded, onToggle, onEdit, onDelete }) {
  return (
    <>
      {/* Das ist die Hauptzeile, die immer sichtbar ist */}
      <tr className="summary-row">
        <td data-label="Datum">{entry.data.date}</td>
        <td data-label="Gewicht (kg)">{entry.data.morning_weight_kg}</td>
        <td data-label="Schlaf (h)">{entry.data.sleep_h}</td>
        <td data-label="Volumen (kg)">{calculateGymVolume(entry.data.gym)}</td>
        <td data-label="Ride (min)">
          {entry.data.ride.done ? entry.data.ride.duration_min : "Nein"}
        </td>
        <td data-label="NP (W)">
          {entry.data.ride.done ? entry.data.ride.NP_W : "N/A"}
        </td>
        <td data-label="Protein (g)">{entry.data.nutrition.totals_P_g}</td>
        <td data-label="Aktion">
          {entry.data.gym.done && (
            <button onClick={onToggle} className="details-button">
              {isExpanded ? "Schließen" : "Details"}
            </button>
          )}
          <button onClick={() => onEdit(entry)} className="edit-button">
            Bearbeiten
          </button>
           <button onClick={() => onDelete(entry)} className="delete-button" style={{ marginLeft: 8 }}>
            Löschen
          </button>
        </td>
      </tr>

      {/* Das ist die Detail-Zeile, die nur bei "isExpanded" angezeigt wird */}
      {isExpanded && (
        <tr className="detail-row">
          <td colSpan="8">
            {" "}
            {/* colSpan muss der Anzahl der Spalten in der Haupttabelle entsprechen */}
            <SessionDetail gymData={entry.data.gym} />
          </td>
        </tr>
      )}
    </>
  );
}

export default SessionRow;

// src/ProgressTable.jsx
import React, { useState } from 'react'; // useState importieren
import SessionRow from './SessionRow.jsx'; // Unsere neue Komponente importieren

function ProgressTable({ progressData, onBackToForm, onEdit, onDelete }) {
  // Dieser State merkt sich die ID der aufgeklappten Zeile
  const [expandedRowId, setExpandedRowId] = useState(null);

  // Diese Funktion wird aufgerufen, wenn ein "Details"-Button geklickt wird
  const handleToggleRow = (rowId) => {
    // Wenn die bereits offene Zeile geklickt wird, schließe sie.
    // Ansonsten öffne die neue Zeile.
    setExpandedRowId(expandedRowId === rowId ? null : rowId);
  };

  return (
    <div className="progress-section">
      <div className="progress-header">
        <h2>Trainingsfortschritt</h2>
        <button onClick={onBackToForm}>Zurück</button>
      </div>
      <div className="table-container">
        <table className="progress-table">
          <thead>
            <tr>
              <th>Datum</th>
              <th>Gewicht (kg)</th>
              <th>Schlaf (h)</th>
              <th>Volumen (kg)</th>
              <th>Ride (min)</th>
              <th>NP (W)</th>
              <th>Protein (g)</th>
              <th>Aktion</th> {/* Neue Spalte für den Button */}
            </tr>
          </thead>
          <tbody>
            {progressData.map(entry => (
              <SessionRow
                key={entry.id}
                entry={entry}
                isExpanded={expandedRowId === entry.id}
                onToggle={() => handleToggleRow(entry.id)}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default ProgressTable;
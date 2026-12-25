// src/SessionDetail.jsx
import React from 'react';

function SessionDetail({ gymData }) {
  if (!gymData || !gymData.sets || gymData.sets.length === 0) {
    return <p>Keine detaillierten Gym-Daten für diesen Tag vorhanden.</p>;
  }

  return (
    <div className="session-detail-container">
      <h4>Workout-Details: {gymData.session_type}</h4>
      <table className="detail-table">
        <thead>
          <tr>
            <th>Übung</th>
            <th>Plan Wdh.</th>
            <th>Plan Last</th>
            <th>Actual Wdh.</th>
            <th>Actual Last (kg)</th>
            <th>RIR</th>
          </tr>
        </thead>
        <tbody>
          {gymData.sets.map((set, index) => (
            <tr key={index}>
              <td>{set.exercise}</td>
              <td>{set.planned_reps}</td>
              <td>{set.planned_load}</td>
              <td>{set.reps}</td>
              <td>{set.load}</td>
              <td>{set.RIR}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default SessionDetail;
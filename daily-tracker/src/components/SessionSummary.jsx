import React from "react";

const value = (input) => typeof input === "number" && Number.isFinite(input) ? input : null;

function loadText(load) {
  const amount = value(load?.value);
  if (amount === null) return "Last unbekannt";
  const details = [typeof load.convention === "string" && load.convention,
    typeof load.label === "string" && load.label].filter(Boolean).join(", ");
  return `Last: ${amount} ${typeof load.unit === "string" && load.unit ? load.unit : "(Einheit unbekannt)"}${details ? ` (${details})` : ""}`;
}

export default function SessionSummary({ session, planned = false, plannedSessions = [] }) {
  const linked = plannedSessions.find((item) => item.session_id === session.planned_session_id);
  const measured = session.measured;
  const conflictingDrift = measured?.HR_drift_pct != null && measured?.HF_drift_pct != null &&
    measured.HR_drift_pct !== measured.HF_drift_pct;
  const drift = conflictingDrift ? null : measured?.HR_drift_pct ?? measured?.HF_drift_pct;
  const metrics = [["NP", measured?.NP_W, "W"], ["Distanz", measured?.distance_km, "km"],
    ["Puls", measured?.avg_HR, "bpm"], ["Pulsdrift", drift, "%"],
    ["RPE", measured?.RPE, ""]].filter(([, number]) => value(number) !== null);
  return (
    <article>
      <h3>{session.sport}</h3>
      {session.objective ? <p>Ziel: {session.objective}</p> : null}
      {session.start_time || session.started_at ? <p>Start: {session.start_time || session.started_at}</p> : null}
      {value(session.duration_min) !== null ? <p>Dauer: {session.duration_min} min</p> : null}
      {session.priority ? <p>Priorität: {session.priority}</p> : null}
      {session.intensity ? <p>Intensität: {session.intensity}</p> : null}
      {session.planned_session_id ? <p>Planbezug: {linked
        ? [linked.sport, linked.objective, linked.start_time].filter(Boolean).join(" · ")
        : "Geplante Einheit in dieser Ansicht nicht verfügbar"} ({session.planned_session_id}).</p> : null}
      {session.provider_activity ? <p>Import: {session.provider_activity.provider}</p> : null}
      {metrics.length ? <p>{metrics.map(([name, number, unit]) => `${name}: ${number}${unit ? ` ${unit}` : ""}`).join(" · ")}</p> : null}
      {conflictingDrift ? <p>Pulsdrift: widersprüchliche gespeicherte Werte.</p> : null}
      {["achilles_0_10", "knee_0_10", "shoulder_0_10"].some((key) => value(measured?.feels?.[key]) !== null)
        ? <p>{[["Achilles", "achilles_0_10"], ["Knie", "knee_0_10"], ["Schulter", "shoulder_0_10"]]
          .filter(([, key]) => value(measured?.feels?.[key]) !== null)
          .map(([name, key]) => `${name}: ${measured.feels[key]}/10`).join(" · ")}</p> : null}
      {typeof measured?.pump_notes === "string" && measured.pump_notes ? <p>{measured.pump_notes}</p> : null}
      {typeof session.notes === "string" && session.notes ? <p>{session.notes}</p> : null}
      {planned ? (session.exercises || []).map((exercise, index) => (
        <div key={index}>
          <strong>{exercise.recorded_name || "Übung unbekannt"}</strong>
          {(exercise.sets || []).map((set, setIndex) => (
            <p key={setIndex}>{set.count} × {set.type || "Satzart unbekannt"}
              {set.reps?.min != null || set.reps?.max != null
                ? ` · Wdh.: ${set.reps.min ?? "?"}–${set.reps.max ?? "?"}` : " · Wdh. unbekannt"}
              {` · ${loadText(set.load)}`}</p>
          ))}
        </div>
      )) : (session.sets || []).map((set) => (
        <p key={set.set_id}>{set.recorded_name || "Übung unbekannt"} · {set.type || "Satzart unbekannt"} ·{" "}
          {value(set.reps) === null ? "Wdh. unbekannt" : `${set.reps} Wdh.`} · {loadText(set.load)}
          {value(set.rir) !== null ? ` · RIR ${set.rir}` : ""}
          {typeof set.tempo === "string" && set.tempo ? ` · Tempo ${set.tempo}` : ""}
          {typeof set.notes === "string" && set.notes ? ` · ${set.notes}` : ""}</p>
      ))}
      {!planned && !session.sets?.length ? <p>Keine Sätze erfasst.</p> : null}
    </article>
  );
}

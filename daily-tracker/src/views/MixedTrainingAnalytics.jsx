import React from "react";
import { fmtDuration, fmtNum } from "../helpers/format.js";

function metric(value, total, unit = "") {
  if (!value || value.average == null) return "–";
  return `${fmtNum(value.average)}${unit} (${value.count}/${total})`;
}

function duration(data) {
  if (!data.duration_count) return "–";
  return `${fmtDuration(data.known_duration_min)} (${data.duration_count}/${data.rides})`;
}

export default function MixedTrainingAnalytics({ data }) {
  if (!data?.week || !data?.month) {
    return <p className="notice is-error" role="alert">Trainingsauswertung enthält ungültige Daten.</p>;
  }
  const { week, month } = data;
  const incomplete = (item) => item.unclassified_sessions > 0 || item.uncertain_legacy_days > 0;
  const rows = [
    ["Rad-Einheiten", week.rides, month.rides],
    ["Bekannte Dauer", duration(week), duration(month)],
    ["NP im Schnitt", metric(week.np_w, week.rides, " W"), metric(month.np_w, month.rides, " W")],
    ["Pulsdrift", metric(week.drift_pct, week.rides, " %"), metric(month.drift_pct, month.rides, " %")],
    ["RPE", metric(week.rpe, week.rides), metric(month.rpe, month.rides)],
    ["Kraft-Einheiten", week.strength_sessions, month.strength_sessions],
    ["Sätze mit Wiederholungen", week.recorded_sets, month.recorded_sets],
  ];
  return (
    <section className="block">
      <h2>Training</h2>
      <table className="plain-table">
        <thead><tr><th scope="col">Kennzahl</th><th scope="col">7 Tage</th><th scope="col">30 Tage</th></tr></thead>
        <tbody>{rows.map(([name, a, b]) => <tr key={name}><th scope="row">{name}</th><td>{a}</td><td>{b}</td></tr>)}</tbody>
      </table>
      <p className="quiet">Messwerte und Dauer: Anzahl bekannter Werte / Rad-Einheiten.</p>
      {incomplete(week) || incomplete(month) ? <p className="notice">
        Nicht eindeutig klassifizierte Einheiten oder fehlende Statusangaben sind nicht in den Sportarten enthalten.
      </p> : null}
      {month.sets_with_unknown_reps || month.strength_sessions_without_sets ? <p className="quiet">
        Unvollständige Satzdaten sind nicht als Sätze mit Wiederholungen gezählt.
      </p> : null}
    </section>
  );
}

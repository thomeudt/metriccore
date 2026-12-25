// src/components/DailyCard.jsx
import React from "react";
import { Shapes } from "../components/Shape.jsx";
import { dayNumber, fmtNum, fmtWeekdayShort, toNumber } from "../helpers/format.js";
import { groupSets, loggedSets } from "../helpers/sessions.js";

const has = (value) => toNumber(value) !== null;

export function DailyCard({ entry, onEdit, onDelete }) {
  const d = entry.data || {};
  const hasGym = !!d.gym?.done;
  const hasRide = !!d.ride?.done;
  const sets = loggedSets(d.gym);
  const ride = d.ride || {};

  const rideFacts = [
    ["Dauer", ride.duration_min, "min", 0],
    ["NP", ride.NP_W, "W", 0],
    ["Distanz", ride.distance_km, "km", 1],
    ["Puls im Mittel", ride.avg_HR, "bpm", 0],
    ["Kadenz", ride.cadence_rpm, "rpm", 0],
    ["Pulsdrift", ride.HR_drift_pct ?? ride.HF_drift_pct, "%", 1],
    ["RPE", ride.RPE, "", 1],
  ].filter(([label, value]) => has(value) &&
    (Number(value) !== 0 || (label === "Pulsdrift" && ride.NP_W > 0)));

  const morning = [
    ["Schlaf", Number(d.sleep_h) > 0 ? `${fmtNum(d.sleep_h, 2)} h` : null],
    ["Gewicht", Number(d.morning_weight_kg) > 0 ? `${fmtNum(d.morning_weight_kg, 1, 1)} kg` : null],
    ["Stress", d.stress],
    ["Energie", d.morning_check?.energy],
    ["Muskelkater", d.morning_check?.soreness],
    ["Beschwerden", d.morning_check?.discomfort],
  ].filter(([, value]) => typeof value === "string" && value.trim());

  const title = [
    hasGym && (d.gym.session_type || "Gym"),
    hasRide && (ride.type || "Fahrt"),
  ].filter(Boolean).join(" und ") || "Morgenwerte";

  const summary = hasGym || hasRide
    ? [
        hasGym && [`${sets.length} Sätze`, has(d.gym.volume_kg) && `${fmtNum(d.gym.volume_kg, 0)} kg`, has(d.gym.RPE) && `RPE ${fmtNum(d.gym.RPE)}`],
        hasRide && [has(ride.duration_min) && `${fmtNum(ride.duration_min, 0)} min`, Number(ride.NP_W) > 0 && `${fmtNum(ride.NP_W, 0)} W NP`],
      ].filter(Boolean).flat().filter(Boolean).join(", ")
    : morning.slice(0, 2).map(([label, value]) => `${label} ${value}`).join(", ");

  const notes = d.day_notes || d.notes;

  return (
    <details className="daily-card">
      <summary>
        <span className="daily-date"><strong>{dayNumber(d.date) || "–"}</strong>{d.date ? fmtWeekdayShort(d.date) : "ohne Datum"}</span>
        <Shapes gym={hasGym} ride={hasRide} gymDone rideDone size={18} />
        <span className="daily-title"><strong>{title}</strong>{summary ? <span>{summary}</span> : null}</span>
        <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5l6 6 6-6" /></svg>
      </summary>

      <div className="daily-body">
        {sets.length ? (
          <dl className="rows">
            {groupSets(sets).map((g, i) => <div key={i}><dt>{g.exercise}</dt><dd>{g.text}</dd></div>)}
          </dl>
        ) : null}
        {d.gym?.pump_notes ? <p>{d.gym.pump_notes}</p> : null}

        {rideFacts.length ? (
          <dl className="rows">
            {rideFacts.map(([label, value, unit, digits]) => (
              <div key={label}><dt>{label}</dt><dd>{[fmtNum(value, digits), unit].filter(Boolean).join(" ")}</dd></div>
            ))}
          </dl>
        ) : null}
        {ride.notes ? <p>{ride.notes}</p> : null}

        {morning.length ? (
          <dl className="rows">
            {morning.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        ) : null}
        {notes ? <p>{notes}</p> : null}

        <div className="daily-actions">
          <button type="button" className="text-button" onClick={() => onEdit(entry)}>Bearbeiten</button>
          <button type="button" className="text-button is-danger" onClick={() => onDelete(entry)}>Löschen</button>
        </div>
      </div>
    </details>
  );
}
export default DailyCard;

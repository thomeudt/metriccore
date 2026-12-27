// src/components/DailyCard.jsx
import React from "react";
import { Shapes } from "../components/Shape.jsx";
import { dayNumber, fmtNum, fmtWeekdayShort, toNumber } from "../helpers/format.js";
import { groupSets, loggedSets, setCount } from "../helpers/sessions.js";
import { displaySessions } from "../helpers/mixedDayDisplay.js";
import SessionDayFields from "../components/SessionDayFields.jsx";

const has = (value) => toNumber(value) !== null;

function shownInSummary(summary, label, value) {
  const parts = summary.split(", ");
  if (label === "NP") return parts.includes(`${fmtNum(value)} W NP`);
  if (label === "RPE") return parts.includes(`RPE ${fmtNum(value)}`);
  return false;
}

function MixedDailyCard({ items, onEdit, onDelete, onOpenV2 }) {
  const date = items[0].date;
  const sessions = items.flatMap((item) => displaySessions([], [item], null));
  const sport = (name) => sessions.filter((session) => session.sport === name && session.shape !== "free");
  const gym = sport("gym"), ride = sport("ride"), other = sport("other");
  return <details className="daily-card">
    <summary>
      <span className="daily-date"><strong>{dayNumber(date) || "–"}</strong>{fmtWeekdayShort(date)}</span>
      <Shapes gym={!!gym.length} ride={!!ride.length} other={!!other.length}
        gymDone={gym.some((s) => s.shape === "filled")} rideDone={ride.some((s) => s.shape === "filled")}
        otherDone={other.some((s) => s.shape === "filled")} size={18} />
      <span className="daily-title"><strong>{sessions.map((session) => session.title).join(" und ") || "Morgenwerte"}</strong>
        {sessions.some((session) => session.summary) ? <span>{sessions.map((session) => session.summary).filter(Boolean).join(", ")}</span> : null}</span>
      <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5l6 6 6-6" /></svg>
    </summary>
    <div className="daily-body">
      {items.map((item, index) => {
        const entries = displaySessions([], [item], null);
        const legacyEntry = item.source === "legacy"
          ? { id: item.legacy_id, date: item.date, data: item.data, revision: item.revision } : null;
        if (legacyEntry) return <DailyCard key={`legacy-${item.legacy_id}`} entry={legacyEntry}
          onEdit={onEdit} onDelete={onDelete} detailsOnly />;
        return <div key={`${item.source}-${item.legacy_id || index}`}>
          {entries.map((session, sessionIndex) => {
            const original = item.data.sessions.find((value) => value.session_id === session.sessionId);
            const measured = original?.measured || {};
            const facts = [
              ["NP", measured.NP_W, "W"], ["Distanz", measured.distance_km, "km"],
              ["Puls im Mittel", measured.avg_HR, "bpm"], ["Kadenz", measured.cadence_rpm, "rpm"],
              ["Pulsdrift", measured.HR_drift_pct ?? measured.HF_drift_pct, "%"], ["RPE", measured.RPE, ""],
            ].filter(([label, value]) => typeof value === "number" && Number.isFinite(value) &&
              !shownInSummary(session.summary, label, value));
            return <div key={session.sessionId || `${session.sport}-${sessionIndex}`}>
              {sessions.length > 1 ? <p><strong>{session.title}</strong></p> : null}
              {session.exercises?.length ? <dl className="rows">{session.exercises.map((exercise, exerciseIndex) =>
                <div key={`${exercise.name}-${exerciseIndex}`}><dt>{exercise.name}</dt><dd>{exercise.text}</dd></div>)}</dl> : null}
              {(original?.sets || []).filter((set) => !(typeof set.reps === "number" && set.reps > 0) &&
                (typeof set.load?.value === "number" || typeof set.rir === "number")).map((set, index) =>
                <p key={set.set_id || index}>{[set.recorded_name,
                  typeof set.load?.value === "number" ? `${fmtNum(set.load.value)} ${set.load.unit || "(Einheit fehlt)"}` : "",
                  typeof set.rir === "number" ? `RIR ${fmtNum(set.rir)}` : ""].filter(Boolean).join(" · ")}</p>)}
              {facts.length ? <dl className="rows">{facts.map(([label, value, unit]) =>
                <div key={label}><dt>{label}</dt><dd>{[fmtNum(value), unit].filter(Boolean).join(" ")}</dd></div>)}</dl> : null}
              {original?.notes ? <p>{original.notes}</p> : null}
              <button type="button" className="text-button"
                aria-label={entries.length > 1 ? `${session.title} bearbeiten, Einheit ${sessionIndex + 1}` : undefined}
                onClick={() => onOpenV2(item.date, session.sport, session.sessionId)}>Bearbeiten</button>
            </div>;
          })}
          <SessionDayFields kind="actuals" day={item.data} readOnly />
          {!entries.length ? <button type="button" className="text-button"
            onClick={() => onOpenV2(item.date, "morning")}>Bearbeiten</button> : null}
        </div>;
      })}
    </div>
  </details>;
}

export function DailyCard({ entry, items, onEdit, onDelete, onOpenV2, detailsOnly = false }) {
  if (items) return <MixedDailyCard items={items} onEdit={onEdit} onDelete={onDelete} onOpenV2={onOpenV2} />;
  const d = entry.data || {};
  const hasGym = !!d.gym?.done;
  const hasRide = !!d.ride?.done;
  const sessions = displaySessions([], [{ source: "legacy", data: d }], null);
  const sets = loggedSets(d.gym);
  const ride = d.ride || {};

  const morning = [
    ["Schlaf", toNumber(d.sleep_h) > 0 ? `${fmtNum(d.sleep_h, 2)} h` : null],
    ["Gewicht", toNumber(d.morning_weight_kg) > 0 ? `${fmtNum(d.morning_weight_kg, 1, 1)} kg` : null],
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
        hasGym && [setCount(sets.length), has(d.gym.volume_kg) && `${fmtNum(d.gym.volume_kg, 0)} kg`, has(d.gym.RPE) && `RPE ${fmtNum(d.gym.RPE)}`],
        hasRide && [has(ride.duration_min) && `${fmtNum(ride.duration_min, 0)} min`, toNumber(ride.NP_W) > 0 && `${fmtNum(ride.NP_W, 0)} W NP`],
      ].filter(Boolean).flat().filter(Boolean).join(", ")
    : morning.slice(0, 2).map(([label, value]) => `${label} ${value}`).join(", ");
  const displayedRideSummary = detailsOnly
    ? sessions.find((session) => session.sport === "ride")?.summary || ""
    : hasRide && toNumber(ride.NP_W) > 0 ? `${fmtNum(ride.NP_W)} W NP` : "";
  const rideFacts = [
    ["Dauer", ride.duration_min, "min", 0],
    ["NP", ride.NP_W, "W", 0],
    ["Distanz", ride.distance_km, "km", 1],
    ["Puls im Mittel", ride.avg_HR, "bpm", 0],
    ["Kadenz", ride.cadence_rpm, "rpm", 0],
    ["Pulsdrift", ride.HR_drift_pct ?? ride.HF_drift_pct, "%", 1],
    ["RPE", ride.RPE, "", 1],
  ].filter(([label, value]) => has(value) && !shownInSummary(displayedRideSummary, label, value) &&
    (toNumber(value) !== 0 || (label === "Pulsdrift" && toNumber(ride.NP_W) > 0)));

  const notes = d.day_notes || d.notes;
  const contents = <>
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
  </>;
  if (detailsOnly) return <div>{contents}</div>;
  return (
    <details className="daily-card">
        <summary>
          <span className="daily-date"><strong>{dayNumber(d.date) || "–"}</strong>{d.date ? fmtWeekdayShort(d.date) : "ohne Datum"}</span>
          <Shapes gym={hasGym} ride={hasRide} gymDone={sessions.some((s) => s.sport === "gym" && s.shape === "filled")}
            rideDone={sessions.some((s) => s.sport === "ride" && s.shape === "filled")} size={18} />
          <span className="daily-title"><strong>{title}</strong>{summary ? <span>{summary}</span> : null}</span>
          <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5l6 6 6-6" /></svg>
        </summary>
        <div className="daily-body">{contents}</div>
    </details>
  );
}
export default DailyCard;

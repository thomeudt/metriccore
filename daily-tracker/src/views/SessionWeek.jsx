import React, { useEffect, useState } from "react";
import { addDaysIso, getWeekDates } from "../helpers/format.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";

export default function SessionWeek({ getJson, date, initialDate, onOpenV2, onOpenHistory }) {
  const [anchor, setAnchor] = useState(initialDate || date);
  const [state, setState] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const dates = getWeekDates(anchor);
  const monday = dates[0];
  const sunday = dates[6];
  const current = state?.monday === monday && state.getJson === getJson && state.refresh === refresh ? state : null;

  useEffect(() => {
    let active = true;
    Promise.all([
      loadTimelineRange(getJson, "plan", monday, sunday),
      loadTimelineRange(getJson, "actual", monday, sunday),
    ]).then(([plans, actuals]) => {
      if (active) setState({ monday, getJson, refresh, plans, actuals, error: "" });
    }).catch((error) => {
      if (active) setState({ monday, getJson, refresh, error: String(error?.message || error) });
    });
    return () => { active = false; };
  }, [getJson, monday, sunday, refresh]);

  return (
    <div className="page">
      <div className="page-head"><h1>Wochenübersicht</h1></div>
      <p className="notice">Versionierte Übersicht: Analysen, Gewichts- und Ernährungsdaten sind hier noch nicht verfügbar.</p>
      <div className="week-nav">
        <button type="button" onClick={() => setAnchor(addDaysIso(anchor, -7))}>Vorherige Woche</button>
        <button type="button" onClick={() => setAnchor(date)}>Heute</button>
        <button type="button" onClick={() => setAnchor(addDaysIso(anchor, 7))}>Nächste Woche</button>
      </div>
      {!current ? <p>Woche wird geladen …</p> : null}
      {current?.error ? <p className="notice is-error" role="alert">Woche konnte nicht geladen werden: {current.error}</p> : null}
      {current?.error ? <button type="button" onClick={() => setRefresh((value) => value + 1)}>Woche erneut laden</button> : null}
      {current?.plans && dates.map((day) => {
        const plans = current.plans.filter((item) => item.date === day);
        const actuals = current.actuals.filter((item) => item.date === day);
        const legacyPlan = plans.some((item) => item.source === "legacy");
        const legacyActual = actuals.some((item) => item.source === "legacy");
        return (
          <section className="block" key={day}>
            <h2>{day}{day === date ? " · Heute" : ""}</h2>
            {plans.length ? plans.map((item) => item.source === "legacy" ? (
              <p key={`plan-${item.date}`}>Bisheriger Tagesplan vorhanden.</p>
            ) : (
              <div key={`plan-${item.date}`}>
                <h3>Geplant</h3>
                {item.data.sessions.length ? item.data.sessions.map((session) => (
                  <p key={session.session_id}>{session.sport}{session.objective ? ` · ${session.objective}` : ""} · ID {session.session_id}</p>
                )) : <p>Keine Einheiten in diesem Plan.</p>}
              </div>
            )) : <p>Kein Tagesplan gespeichert.</p>}
            {actuals.map((item) => item.source === "legacy" ? (
              <p key={`actual-${item.legacy_id}`}>Bisheriger Ist-Eintrag vorhanden.</p>
            ) : (
              <div key={`actual-${item.date}`}>
                <h3>Erfasst</h3>
                {item.data.sessions.length ? item.data.sessions.map((session) => (
                  <p key={session.session_id}>{session.sport} · {session.sets.length} Sätze · ID {session.session_id}</p>
                )) : <p>Keine Einheiten in diesem Ist-Tag.</p>}
              </div>
            ))}
            {legacyPlan && legacyActual ? (
              <button type="button" onClick={onOpenHistory}>Bisherige Einträge im Verlauf öffnen</button>
            ) : (
              <button type="button" onClick={() => onOpenV2(day)}>Einheiten für {day} öffnen</button>
            )}
          </section>
        );
      })}
    </div>
  );
}

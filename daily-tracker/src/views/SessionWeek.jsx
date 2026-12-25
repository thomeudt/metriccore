import React, { useEffect, useState } from "react";
import { addDaysIso, getWeekDates } from "../helpers/format.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import SessionSummary from "../components/SessionSummary.jsx";
import LegacySessionSummary from "../components/LegacySessionSummary.jsx";
import { countSessions, sessionCountText } from "../helpers/sessionCounts.js";

export default function SessionWeek({ getJson, date, initialDate, onOpenV2, onOpenHistory, onOpenDailyPlan, onStartEntry, dashboard }) {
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
      {dashboard}
      <div className="week-nav">
        <button type="button" onClick={() => setAnchor(addDaysIso(anchor, -7))}>Vorherige Woche</button>
        <button type="button" onClick={() => setAnchor(date)}>Heute</button>
        <button type="button" onClick={() => setAnchor(addDaysIso(anchor, 7))}>Nächste Woche</button>
      </div>
      {!current ? <p>Woche wird geladen …</p> : null}
      {current?.error ? <p className="notice is-error" role="alert">Woche konnte nicht geladen werden: {current.error}</p> : null}
      {current?.error ? <button type="button" onClick={() => setRefresh((value) => value + 1)}>Woche erneut laden</button> : null}
      {current?.plans && current?.actuals ? <p>
        Gespeicherte Einheiten diese Woche: {sessionCountText(countSessions(current.plans, "plan"))} geplant ·{" "}
        {sessionCountText(countSessions(current.actuals, "actual"))} erfasst.
      </p> : null}
      {current?.plans && dates.map((day) => {
        const plans = current.plans.filter((item) => item.date === day);
        const actuals = current.actuals.filter((item) => item.date === day);
        const legacyPlan = plans.some((item) => item.source === "legacy");
        const legacyActual = actuals.some((item) => item.source === "legacy");
        const sessionPlan = plans.some((item) => item.source === "v2");
        const sessionActual = actuals.some((item) => item.source === "v2");
        return (
          <section className="block" key={day}>
            <h2>{day}{day === date ? " · Heute" : ""}</h2>
            <p>Gespeicherte Einheiten: {sessionCountText(countSessions(plans, "plan"))} geplant ·{" "}
              {sessionCountText(countSessions(actuals, "actual"))} erfasst.</p>
            {plans.length ? plans.map((item) => item.source === "legacy" ? (
              <div key={`plan-${item.date}`}><p>Tagesplan vorhanden.</p><LegacySessionSummary data={item.data} planned /></div>
            ) : (
              <div key={`plan-${item.date}`}>
                <h3>Geplant</h3>
                {item.data.sessions.length ? item.data.sessions.map((session) => (
                  <SessionSummary key={session.session_id} session={session} planned />
                )) : <p>Keine Einheiten in diesem Plan.</p>}
              </div>
            )) : <p>Kein Tagesplan gespeichert.</p>}
            {actuals.map((item) => item.source === "legacy" ? (
              <div key={`actual-${item.legacy_id}`}><p>Trainingseintrag vorhanden.</p><LegacySessionSummary data={item.data} /></div>
            ) : (
              <div key={`actual-${item.date}`}>
                <h3>Erfasst</h3>
                {item.data.sessions.length ? item.data.sessions.map((session) => (
                  <SessionSummary key={session.session_id} session={session}
                    plannedSessions={plans.filter((entry) => entry.source === "v2").flatMap((entry) => entry.data.sessions)} />
                )) : <p>Keine Einheiten in diesem Ist-Tag.</p>}
              </div>
            ))}
            {(legacyPlan || sessionPlan) && onOpenDailyPlan ? (
              <button type="button" onClick={() => onOpenDailyPlan(day)}>Tagesplan für {day} öffnen</button>
            ) : null}
            {legacyActual ? (
              <button type="button" onClick={onOpenHistory}>Trainingseintrag im Verlauf öffnen</button>
            ) : null}
            {sessionActual && legacyActual ? <p className="notice is-error">
              Für diesen Tag liegen mehrere Trainingseinträge vor; bitte die Daten zuerst prüfen.
            </p> : null}
            {!legacyActual && (sessionActual || sessionPlan) && onStartEntry ? (
              <button type="button" onClick={() => onStartEntry(day)}>Training für {day} erfassen</button>
            ) : null}
            {!plans.length && !actuals.length && onOpenV2 ? (
              <button type="button" onClick={() => onOpenV2(day)}>Einheiten für {day} öffnen</button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

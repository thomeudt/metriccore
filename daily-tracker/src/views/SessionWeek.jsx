import React, { useEffect, useState } from "react";
import { addDaysIso, fmtDayMonth, fmtWeekday, fmtWeekdayShort, getWeekDates } from "../helpers/format.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import SessionSummary from "../components/SessionSummary.jsx";
import LegacySessionSummary from "../components/LegacySessionSummary.jsx";
import WeekStrip, { WeekArrow } from "../components/WeekStrip.jsx";
import { countSessions, sessionCountText } from "../helpers/sessionCounts.js";
import { sportLabel, sportTab } from "../helpers/sessionSport.js";

function sportPresent(items, sport, kind) {
  const names = sport === "gym" ? ["gym", "strength", "kraft"] : ["ride", "cycling", "bike", "rad"];
  return items.some((item) => item.source === "v2"
    ? item.data.sessions.some((session) => names.includes(session.sport.trim().toLowerCase()))
    : item.data?.[sport]?.[kind === "plan" ? "planned" : "done"] === true);
}

function titleFor(items, kind) {
  for (const item of items) {
    if (item.source === "v2") {
      const session = item.data.sessions[0];
      if (session) return typeof session.objective === "string" && session.objective.trim()
        ? session.objective : session.sport;
    } else {
      for (const sport of ["gym", "ride"]) {
        const data = item.data?.[sport];
        if (data?.[kind === "plan" ? "planned" : "done"] !== true) continue;
        const title = sport === "gym" ? data.session_type : data.type;
        return typeof title === "string" && title.trim() ? title : sport === "gym" ? "Kraft" : "Rad";
      }
    }
  }
  return "";
}

function SelectedDay({ day, today, plans, actuals, onOpenV2, onOpenHistory, onOpenDailyPlan, onStartEntry }) {
  const legacyPlan = plans.some((item) => item.source === "legacy");
  const legacyActual = actuals.some((item) => item.source === "legacy");
  const sessionPlan = plans.some((item) => item.source === "v2");
  const sessionActual = actuals.some((item) => item.source === "v2");
  const actualSessions = actuals.filter((item) => item.source === "v2").flatMap((item) => item.data.sessions);
  const plannedSessions = plans.filter((item) => item.source === "v2").flatMap((item) => item.data.sessions)
    .filter((session) => !actualSessions.some((actual) => actual.planned_session_id === session.session_id));
  const sessions = [...actualSessions, ...plannedSessions];
  return (
    <section className="block" key={day}>
      <h2>{day}{day === today ? " · Heute" : ""}</h2>
      <p>Gespeicherte Einheiten: {sessionCountText(countSessions(plans, "plan"))} geplant ·{" "}
        {sessionCountText(countSessions(actuals, "actual"))} erfasst.</p>
      {plans.length ? <details>
        <summary>Tagesplan anzeigen</summary>
        {plans.map((item) => item.source === "legacy" ? (
          <div key={`plan-legacy-${item.date}`}><p>Tagesplan vorhanden.</p><LegacySessionSummary data={item.data} planned /></div>
        ) : (
          <div key={`plan-v2-${item.date}`}>
            <h3>Geplant</h3>
            {item.data.sessions.length ? item.data.sessions.map((session) => (
              <SessionSummary key={session.session_id} session={session} planned />
            )) : <p>Keine Einheiten in diesem Plan.</p>}
          </div>
        ))}
      </details> : <p>Kein Tagesplan gespeichert.</p>}
      {actuals.length ? <details>
        <summary>Trainingseinträge anzeigen</summary>
        {actuals.map((item) => item.source === "legacy" ? (
          <div key={`actual-${item.legacy_id}`}><p>Trainingseintrag vorhanden.</p><LegacySessionSummary data={item.data} /></div>
        ) : (
          <div key={`actual-v2-${item.date}`}>
            <h3>Erfasst</h3>
            {item.data.sessions.length ? item.data.sessions.map((session) => (
              <SessionSummary key={session.session_id} session={session}
                plannedSessions={plans.filter((entry) => entry.source === "v2").flatMap((entry) => entry.data.sessions)} />
            )) : <p>Keine Einheiten in diesem Ist-Tag.</p>}
          </div>
        ))}
      </details> : null}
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
        sessions.length ? sessions.map((session, index) => (
          <button type="button" className="secondary" key={session.session_id}
            aria-label={sessions.length > 1 ? `${sportLabel(session.sport)} öffnen, Einheit ${index + 1}` : undefined}
            onClick={() => onStartEntry(day, sportTab(session.sport), session.session_id)}>
            {sessions.length > 1 ? `${session.objective || sportLabel(session.sport)} öffnen` : `Training für ${day} erfassen`}
          </button>
        )) : <button type="button" className="secondary" onClick={() => onStartEntry(day, "other")}>Training erfassen</button>
      ) : null}
      {!plans.length && !actuals.length && onOpenV2 ? (
        <button type="button" onClick={() => onOpenV2(day)}>Einheiten für {day} öffnen</button>
      ) : null}
    </section>
  );
}

export default function SessionWeek({ getJson, date, initialDate, onDateChange, onOpenV2, onOpenHistory, onOpenDailyPlan, onStartEntry, dashboard }) {
  const [anchor, setAnchor] = useState(initialDate || date);
  const [state, setState] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const dates = getWeekDates(anchor);
  const monday = dates[0];
  const sunday = dates[6];
  const current = state?.monday === monday && state.getJson === getJson && state.refresh === refresh ? state : null;
  const selectDate = (next) => {
    setAnchor(next);
    onDateChange?.(next);
  };
  const shiftWeek = (weeks) => selectDate(addDaysIso(anchor, weeks * 7));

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

  const days = dates.map((day) => {
    const plans = current?.plans?.filter((item) => item.date === day) || [];
    const actuals = current?.actuals?.filter((item) => item.date === day) || [];
    const gymDone = sportPresent(actuals, "gym", "actual");
    const rideDone = sportPresent(actuals, "ride", "actual");
    return {
      iso: day, plans, actuals, isToday: day === date, gymDone, rideDone,
      gym: gymDone || sportPresent(plans, "gym", "plan"),
      ride: rideDone || sportPresent(plans, "ride", "plan"),
      title: current?.error ? "Daten nicht verfügbar" : !current ? "Wird geladen …"
        : titleFor(actuals, "actual") || titleFor(plans, "plan") ||
          (plans.length || actuals.length ? "Einträge vorhanden" : "Keine Einheiten gespeichert"),
      state: current?.plans && current?.actuals
        ? `${sessionCountText(countSessions(plans, "plan"))} geplant · ${sessionCountText(countSessions(actuals, "actual"))} erfasst`
        : "Status unbekannt",
    };
  });
  const selected = days.find((day) => day.iso === anchor);
  const plans = selected?.plans || [];
  const actuals = selected?.actuals || [];

  return (
    <div className="home">
      <div className="page-head">
        <h1><span className="wide-only">{fmtWeekday(anchor)}, </span><span className="narrow-only">{fmtWeekdayShort(anchor)}, </span>{fmtDayMonth(anchor)}</h1>
        <div className="week-nav">
          {anchor !== date ? <button type="button" className="text-button" onClick={() => selectDate(date)}>Heute</button> : null}
          <WeekArrow direction={-1} className="icon-button wide-only" onClick={() => shiftWeek(-1)} />
          <WeekArrow direction={1} className="icon-button wide-only" onClick={() => shiftWeek(1)} />
        </div>
      </div>
      <WeekStrip days={days} viewDate={anchor} onPick={selectDate} onShiftWeek={shiftWeek} />
      <div className="home-columns">
        <div className="home-main">
          {!current ? <p>Woche wird geladen …</p> : null}
          {current?.error ? <p className="notice is-error" role="alert">Woche konnte nicht geladen werden: {current.error}</p> : null}
          {current?.error ? <button type="button" onClick={() => setRefresh((value) => value + 1)}>Woche erneut laden</button> : null}
          {current?.plans && current?.actuals ? <p>
            Gespeicherte Einheiten diese Woche: {sessionCountText(countSessions(current.plans, "plan"))} geplant ·{" "}
            {sessionCountText(countSessions(current.actuals, "actual"))} erfasst.
          </p> : null}
          {current?.plans && current?.actuals ? <SelectedDay key={anchor} day={anchor} today={date}
            plans={plans} actuals={actuals} onOpenV2={onOpenV2} onOpenHistory={onOpenHistory}
            onOpenDailyPlan={onOpenDailyPlan} onStartEntry={onStartEntry} /> : null}
        </div>
        {typeof dashboard === "function"
          ? dashboard({ date: anchor, actuals, loaded: !!current?.plans && !!current?.actuals })
          : dashboard}
      </div>
    </div>
  );
}

import React, { useState } from "react";
import { useSwipe } from "../hooks/useSwipe.js";
import { HeroShapes, Shapes } from "./Shape.jsx";

function DayContext({ day }) {
  return <>
    {day.plannedWas ? <p>Geplant war: {day.plannedWas}</p> : null}
    {day.override ? <p className="notice">Plananpassung{typeof day.override.type === "string" && day.override.type
      ? ` (${day.override.type})` : ""}: {typeof day.override.notes === "string" && day.override.notes ? day.override.notes : "aktiv"}</p> : null}
    {day.notes?.length ? <details className="more"><summary>Hinweis{day.notes.length > 1 ? "e" : ""}</summary>
      {day.notes.map((note) => <p key={note}>{note}</p>)}</details> : null}
  </>;
}

export default function DayHero({ day, onStartEntry, onEditLegacy, onShiftDay, onOpenDailyPlan, canEditPlan }) {
  const swipe = useSwipe(onShiftDay);
  const [choiceDate, setChoiceDate] = useState(null);
  const editPlan = (session) => onOpenDailyPlan?.(day.iso,
    session?.source === "v2" || session?.source === "legacy"
      ? { source: session.source, sessionId: session.planSessionId || null } : undefined);
  return <div className="day-heroes" aria-live="polite" {...swipe}>
    {day.sessions.length ? day.sessions.map((session, index) => {
      const single = day.sessions.length === 1;
      const planAction = session.action === "Plan bearbeiten";
      const hasPlan = canEditPlan && (session.source !== "v2" || session.planSessionId);
      return <section className="hero" key={`${session.source}-${session.sessionId || session.legacyId || session.sport}-${index}`}>
        {single && session.shape !== "free" && session.sport !== "other"
          ? <HeroShapes gym={session.sport === "gym"} ride={session.sport === "ride"}
            gymDone={session.shape === "filled"} rideDone={session.shape === "filled"} />
          : <div className={single && session.shape !== "free" ? "hero-session-shape hero-session-shape-large" : "hero-session-shape"}>
            <Shapes gym={session.sport === "gym" && session.shape !== "free"}
              ride={session.sport === "ride" && session.shape !== "free"}
              other={session.sport === "other" && session.shape !== "free"}
              gymDone={session.shape === "filled"} rideDone={session.shape === "filled"}
              otherDone={session.shape === "filled"} size={single && session.shape !== "free" ? 112 : 32} />
          </div>}
        {session.state ? <p className="hero-state">{session.state}</p> : null}
        <div className="hero-text">
          <h2>{session.title}</h2>
          {session.summary ? <p>{session.summary}</p> : null}
          {session.exercises?.length ? <>
            <ul className="hero-exercises">{session.exercises.slice(0, 4).map((exercise, i) =>
              <li key={`${exercise.name}-${i}`}><span>{exercise.name}</span>{exercise.text ? <span>{exercise.text}</span> : null}</li>)}</ul>
            {session.exercises.length >= 5 ? <details className="more"><summary>{session.exercises.length - 4} weitere {session.exercises.length === 5 ? "Übung" : "Übungen"}</summary><ul className="hero-exercises">
              {session.exercises.slice(4).map((exercise, i) => <li key={`${exercise.name}-${i}`}>
                <span>{exercise.name}</span>{exercise.text ? <span>{exercise.text}</span> : null}</li>)}</ul></details> : null}
          </> : null}
          {index === 0 ? <DayContext day={day} /> : null}
          <div className="hero-actions">
            {(planAction ? onOpenDailyPlan : onStartEntry || (session.legacyEntry && onEditLegacy)) ? <button type="button" className="primary"
              onClick={() => planAction ? editPlan(session) : session.legacyEntry && onEditLegacy
                ? onEditLegacy(session.legacyEntry, session.sport)
                : onStartEntry(day.iso, session.sport, session.sessionId || null)}>{session.action}</button> : null}
            {!planAction && hasPlan && onOpenDailyPlan ? <button type="button" className="secondary"
              onClick={() => editPlan(session)}>Plan bearbeiten</button> : null}
          </div>
        </div>
      </section>;
    }) : <section className="hero">
      <div className="hero-session-shape"><Shapes size={32} /></div>
      <div className="hero-text"><h2>{day.rest ? "Ruhetag" : "Nichts geplant"}</h2>
        <DayContext day={day} />
        <div className="hero-actions">
          {!day.isFuture && onStartEntry ? <button type="button" className="primary"
            aria-expanded={choiceDate === day.iso} onClick={() => setChoiceDate(choiceDate === day.iso ? null : day.iso)}>
            Training eintragen</button> : null}
          {onOpenDailyPlan && (!day.rest || day.isFuture) ? <button type="button"
            className={day.isFuture ? "primary" : "secondary"} onClick={() => editPlan()}>Training planen</button> : null}
        </div>
        {choiceDate === day.iso && !day.isFuture ? <div className="hero-actions">
          {[["gym", "Kraft"], ["ride", "Rad"], ["other", "Weitere"]].map(([sport, label]) =>
            <button type="button" className="secondary" key={sport} onClick={() => onStartEntry(day.iso, sport)}>{label}</button>)}
        </div> : null}
      </div>
    </section>}
  </div>;
}

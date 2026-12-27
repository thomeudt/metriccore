import React, { useState } from "react";
import PlanSelector from "../components/PlanSelector.jsx";
import { Shapes } from "../components/Shape.jsx";
import { useSessionWeek } from "../hooks/useSessionWeek.js";
import { daysBetweenIso, fmtDayMonth, fmtNum, fmtRange, fmtWeekdayShort, toNumber } from "../helpers/format.js";
import { displaySessions, hasMultipleActualDays } from "../helpers/mixedDayDisplay.js";
import { classifySession } from "../helpers/sessions.js";
import SessionWeek from "./SessionWeek.jsx";

function targetText(t) {
  if (!t) return "";
  const waist = fmtRange(t.waist_cm_range, "cm");
  const navel = fmtRange(t.navel_cm_range, "cm");
  return [
    toNumber(t.weight_kg_max) ? `höchstens ${fmtNum(t.weight_kg_max)} kg` : null,
    toNumber(t.weight_kg_target) ? `Zielgewicht ${fmtNum(t.weight_kg_target)} kg` : null,
    toNumber(t.aspirational_weight_kg) ? `Wunschgewicht ${fmtNum(t.aspirational_weight_kg)} kg` : null,
    waist ? `Taille ${waist}` : null,
    navel ? `Bauchnabel ${navel}` : null,
  ].filter(Boolean).join(", ");
}

function validCompetitionDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function PhaseWeeks({ phase, date }) {
  const total = Math.max(1, Math.ceil((daysBetweenIso(phase.start_date, phase.end_date) + 1) / 7));
  const current = Math.min(total, Math.max(1, Math.floor(daysBetweenIso(phase.start_date, date) / 7) + 1));
  return (
    <>
      <div className="phase-weeks" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => <i key={i} className={i < current ? "is-done" : ""} />)}
      </div>
      <p className="phase-meta"><span>Woche {current} von {total}</span><span>noch {Math.max(0, daysBetweenIso(date, phase.end_date))} Tage</span></p>
    </>
  );
}

function Season({ phases, date }) {
  const valid = phases.filter((p) => p?.start_date && p?.end_date);
  if (!valid.length) return null;
  const start = valid.reduce((a, p) => (p.start_date < a ? p.start_date : a), valid[0].start_date);
  const end = valid.reduce((a, p) => (p.end_date > a ? p.end_date : a), valid[0].end_date);
  const total = daysBetweenIso(start, end) + 1;
  return (
    <section className="block">
      <h2>Saison</h2>
      <ol className="season">
        {valid.map((p) => {
          const state = p.end_date < date ? "is-past" : p.start_date <= date ? "is-current" : "is-next";
          return (
            <li key={`${p.name}-${p.start_date}`} className={state} aria-current={state === "is-current" ? "step" : undefined}>
              <span
                className="season-bar"
                aria-hidden="true"
                style={{
                  marginLeft: `${(daysBetweenIso(start, p.start_date) / total) * 100}%`,
                  width: `${((daysBetweenIso(p.start_date, p.end_date) + 1) / total) * 100}%`,
                }}
              />
              <span>{p.name}, bis {fmtDayMonth(p.end_date)}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default function PlanView({ getJson, date, withApi, authHeaders, onPlanChanged, onOpenDailyPlan, onOpenV2, onOpenHistory, onStartEntry, onEditLegacy }) {
  const [selectedDate, setSelectedDate] = useState(date);
  const [weekVersion, setWeekVersion] = useState(0);
  const week = useSessionWeek(getJson, selectedDate, weekVersion);
  const { dates } = week;
  const byDate = Object.fromEntries(Object.entries(week.data?.byDate || {}).map(([iso, value]) => [iso,
    value ? { ...value, snapshot: { ...value.snapshot, ftp_target: value.ftp_target ?? value.snapshot?.ftp_target } } : null]));
  const error = week.error, loading = week.loading;
  const plans = week.data ? Object.fromEntries(week.data.plans.filter((item) => item.source === "legacy")
    .map((item) => [item.date, item.data])) : null;
  const mixed = [...(week.data?.plans || []), ...(week.data?.actuals || [])].some((item) => item.source === "v2") ||
    hasMultipleActualDays(week.data?.actuals || []);
  const training = byDate[selectedDate];
  const phase = training?.macro_phase;
  const nutrition = training?.nutrition;
  const ftpTarget = toNumber(training?.snapshot?.ftp_target);
  const milestones = (Array.isArray(training?.milestones) ? training.milestones : [])
    .filter((m) => m?.date && m.date >= date)
    .sort((a, b) => a.date.localeCompare(b.date));
  const competitions = (Array.isArray(training?.performance_goals?.competitions)
    ? training.performance_goals.competitions : [])
    .filter((event) => validCompetitionDate(event?.date) && event.date >= date &&
      typeof event.name === "string" && event.name.trim())
    .sort((a, b) => a.date.localeCompare(b.date));
  const next = milestones[0];

  return (
    <div className="page">
      <div className="page-head"><h1>Plan</h1></div>
      {error ? <p className="notice is-error" role="alert">Der Plan konnte nicht geladen werden ({error}).</p> : null}
      {loading ? <p className="quiet">Plan wird geladen …</p> : null}

      {phase ? (
        <section className="phase-panel">
          <p>{fmtDayMonth(phase.start_date)} bis {fmtDayMonth(phase.end_date)}</p>
          <h2>{phase.name}</h2>
          {ftpTarget !== null && ftpTarget > 0 ? <p>FTP-Ziel: {fmtNum(ftpTarget)} W</p> : null}
          {phase.start_date && phase.end_date ? <PhaseWeeks phase={phase} date={date} /> : null}
        </section>
      ) : training ? (
        <>
          <p className="quiet">Für heute ist keine Phase hinterlegt.</p>
          {ftpTarget !== null && ftpTarget > 0 ? (
            <section className="block"><h2>FTP-Ziel</h2><p>{fmtNum(ftpTarget)} W</p></section>
          ) : null}
        </>
      ) : null}

      {training?.override ? <p className="notice">Plananpassung ({training.override.type}): {training.override.notes || "aktiv"}</p> : null}

      {next ? (
        <section className="block">
          <h2>Nächster Meilenstein</h2>
          <div className="milestone">
            <p className="milestone-days"><strong>{daysBetweenIso(date, next.date)}</strong> Tage</p>
            <div><p><strong>{next.label}</strong></p><p className="quiet">{[fmtDayMonth(next.date), targetText(next.targets)].filter(Boolean).join(", ")}</p></div>
          </div>
        </section>
      ) : null}

      {competitions.length ? (
        <section className="block">
          <h2>Kommende Wettkämpfe</h2>
          <ul className="focus-list competition-list">
            {competitions.map((event, index) => (
              <li key={`${event.date}-${event.name}-${index}`}>
                {event.sport === "gym" || event.sport === "bike" ? (
                  <Shapes gym={event.sport === "gym"} ride={event.sport === "bike"} />
                ) : null}
                <span>{event.name}</span>
                <time className="quiet" dateTime={event.date}>{fmtDayMonth(event.date)} {event.date.slice(0, 4)}</time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {mixed ? <SessionWeek getJson={getJson} date={date} onOpenV2={onOpenV2}
        onDateChange={setSelectedDate} sharedWeek={week} onRetry={() => setWeekVersion((value) => value + 1)}
        onOpenHistory={onOpenHistory} onOpenDailyPlan={onOpenDailyPlan} onStartEntry={onStartEntry} onEditLegacy={onEditLegacy} /> : week.data ? (
        <section className="block">
          <h2>Diese Woche</h2>
          <ul className="plan-week">
            {dates.map((iso) => {
              const rawTemplate = byDate[iso]?.training_day?.template;
              const template = rawTemplate?.type || rawTemplate?.session ? rawTemplate : null;
              const dayPlans = week.data.plans.filter((item) => item.date === iso);
              const dayActuals = week.data.actuals.filter((item) => item.date === iso);
              const sessions = displaySessions(dayPlans, dayActuals, template);
              const gym = sessions.filter((session) => session.sport === "gym" && session.shape !== "free");
              const ride = sessions.filter((session) => session.sport === "ride" && session.shape !== "free");
              const rest = !sessions.length && (dayPlans.length > 0 || classifySession(template).rest);
              const done = sessions.some((session) => session.shape === "filled");
              return (
                <li key={iso} className={iso === date ? "is-today" : ""}>
                  <span>{fmtWeekdayShort(iso)}</span>
                  <Shapes gym={!!gym.length} ride={!!ride.length}
                    gymDone={gym.some((session) => session.shape === "filled")}
                    rideDone={ride.some((session) => session.shape === "filled")} />
                  <span>{sessions[0]?.title || (rest ? "Ruhetag" : "Nichts geplant")}</span>
                  <span className="quiet">{done ? "erledigt" : iso === date ? "heute" : ""}</span>
                  {plans && !done && onOpenDailyPlan ? <button type="button" className="text-button"
                    aria-label={`Plan für ${fmtDayMonth(iso)} bearbeiten`} onClick={() => onOpenDailyPlan(iso)}>Bearbeiten</button> : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {nutrition?.targets ? (
        <section className="block">
          <h2>Ernährung laut Plan</h2>
          <dl className="facts">
            <div><dt>Protein</dt><dd>{fmtRange(nutrition.targets.protein_g, "g") || "–"}</dd></div>
            <div><dt>Kohlenhydrate</dt><dd>{fmtRange(nutrition.targets.carbs_g, "g") || "–"}</dd></div>
            <div><dt>Fett</dt><dd>{fmtRange(nutrition.targets.fat_g, "g") || "–"}</dd></div>
          </dl>
        </section>
      ) : null}

      {Array.isArray(phase?.focus) && phase.focus.length ? (
        <section className="block">
          <h2>Schwerpunkte der Phase</h2>
          <ul className="focus-list">{phase.focus.map((f) => <li key={f}>{f}</li>)}</ul>
        </section>
      ) : null}

      <Season phases={Array.isArray(training?.macrocycle) ? training.macrocycle : []} date={date} />
      <PlanSelector withApi={withApi} authHeaders={authHeaders} onChanged={onPlanChanged} />
    </div>
  );
}

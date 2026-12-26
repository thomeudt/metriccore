// HomeDashboard.jsx
import React, { useEffect, useMemo, useState } from "react";
import MacroTrafficLight from "./MacroTrafficLight.jsx";
import WeightChart from "./WeightChart.jsx";
import CheckInCard from "./CheckInCard.jsx";
import { HeroShapes, Shapes } from "../components/Shape.jsx";
import WeekStrip, { WeekArrow } from "../components/WeekStrip.jsx";
import { useSwipe } from "../hooks/useSwipe.js";
import { useTrainingWeek } from "../hooks/useTrainingWeek.js";
import {
  addDaysIso, daysBetweenIso, fmtDayMonth, fmtDuration, fmtNum, fmtShortDate,
  fmtWeekday, fmtWeekdayShort, toNumber,
} from "../helpers/format.js";
import { matchesGroup, muscleGroup } from "../helpers/muscles.js";
import { entryData, entryDate, loggedSets } from "../helpers/sessions.js";
import { actualsByDate, displayDay } from "../helpers/dayPlanDisplay.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import SessionWeek from "./SessionWeek.jsx";
import MixedTrainingAnalytics from "./MixedTrainingAnalytics.jsx";
import StrengthProgression from "./StrengthProgression.jsx";

const WEIGHT_RANGES = [
  { key: "7", label: "7 T", name: "7 Tage" },
  { key: "30", label: "30 T", name: "30 Tage" },
  { key: "90", label: "90 T", name: "90 Tage" },
  { key: "all", label: "Alle", name: "Gesamter Zeitraum" },
];

// ---------- Normalizers ----------
function normalizeActualsResponse(raw) {
  const items = Array.isArray(raw) ? raw : (raw?.items ?? raw?.rows ?? raw?.data ?? []);
  return items.map((r) => {
    let data = r?.data;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch { /* Rohtext behalten */ }
    }
    // FLATTEN: gym/ride/nutrition/supps/body direkt am Record
    return { ...r, ...(data && typeof data === "object" ? data : {}), data };
  });
}


// ---------- Analytics helpers ----------
function inWindow(dateIso, endIso, days) {
  if (!dateIso || !endIso) return false;
  const end = new Date(`${endIso}T00:00:00Z`).getTime();
  const start = new Date(`${addDaysIso(endIso, -(days - 1))}T00:00:00Z`).getTime();
  const t = new Date(`${dateIso}T00:00:00Z`).getTime();
  return t >= start && t <= end;
}

function avg(nums) {
  const xs = nums.filter((n) => Number.isFinite(n));
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function round1(x) {
  return Number.isFinite(x) ? Math.round(x * 10) / 10 : null;
}

// ---------- Ride analytics ----------
function computeRideAnalytics(actualsRows, endIso, trainingDashboard) {
  const rows = actualsRows || [];

  function calc(days) {
    const rides = rows
      .map((r) => {
        const data = r?.data || r;
        const date = r?.date || data?.date;
        const ride = data?.ride;
        if (!ride?.done) return null;
        if (!inWindow(date, endIso, days)) return null;

        return {
          date,
          duration_min: Number(ride.duration_min),
          NP_W: Number(ride.NP_W),
          HR_drift_pct: Number(ride.HR_drift_pct),
          RPE: Number(ride.RPE),
        };
      })
      .filter(Boolean);

    const count = rides.length;
    const totalMin = rides.reduce(
      (s, x) => s + (Number.isFinite(x.duration_min) ? x.duration_min : 0),
      0
    );

    const npAvg = avg(rides.map((x) => x.NP_W));
    const driftAvg = avg(rides.map((x) => x.HR_drift_pct));
    const rpeAvg = avg(rides.map((x) => x.RPE));

    let daysSince = null;
    if (count) {
      const last = rides.map((x) => x.date).sort().slice(-1)[0];
      const tLast = new Date(`${last}T00:00:00Z`).getTime();
      const tEnd = new Date(`${endIso}T00:00:00Z`).getTime();
      daysSince = Math.round((tEnd - tLast) / (24 * 3600 * 1000));
    }

    return {
      days,
      count,
      totalMin: Math.round(totalMin),
      npAvg: round1(npAvg),
      driftAvg: round1(driftAvg),
      rpeAvg: round1(rpeAvg),
      daysSinceLastRide: daysSince,
    };
  }

  const a7 = calc(7);
  const a30 = calc(30);

  const weeklyTarget = trainingDashboard?.macro_phase?.weekly_structure?.rides_per_week_target ?? null;
  const driftTarget = trainingDashboard?.performance_goals?.bike?.z2_decoupling_target_pct ?? null;

  return { a7, a30, weeklyTarget, driftTarget };
}

// ---------- Weakpoints ----------
function computeWeakpoints(actualsRows, endIso, trainingDashboard, catalog = []) {
  const rows = actualsRows || [];
  const priority =
    trainingDashboard?.performance_goals?.gym?.priority_muscle_groups ||
    ["quads_vmo", "calves_left_bias", "delts_rear_side", "arms_triceps_bias"];

  function calc(days) {
    const bucket = {};
    priority.forEach((k) => (bucket[k] = { sets: 0, hit: false }));

    const windowRows = rows
      .map((r) => {
        const data = r?.data || r;
        const date = r?.date || data?.date;
        if (!inWindow(date, endIso, days)) return null;
        const gym = data?.gym;
        if (!gym?.done) return null;
        return { gym };
      })
      .filter(Boolean);

    let hasSetsData = false;

    for (const wr of windowRows) {
      const sets = Array.isArray(wr.gym?.sets) ? loggedSets(wr.gym) : null;
      if (!sets) continue;
      hasSetsData = true;

      for (const set of sets) {
        const ex = set?.exercise;
        if (!ex) continue;
        for (const k of priority) {
          if (matchesGroup(ex, muscleGroup(k))) {
            bucket[k].sets += 1;
            bucket[k].hit = true;
          }
        }
      }
    }
    let unmatchedV2Sets = 0;
    for (const item of rows.filter((entry) => entry?.source === "v2" && inWindow(entry.date, endIso, days))) {
      for (const session of item.data.sessions) {
        if (!["strength", "gym", "kraft"].includes(session.sport.trim().toLowerCase())) continue;
        for (const set of session.sets.filter((entry) => typeof entry.reps === "number" && entry.reps > 0)) {
          const matches = typeof set.exercise_id === "string" && set.exercise_id
            ? catalog.filter((entry) => entry?.id === set.exercise_id) : [];
          const definition = matches.length === 1 ? matches[0] : null;
          if (!definition || !Array.isArray(definition.primary_muscles) ||
              (set.variant_id && (!Array.isArray(definition.variants) ||
                !definition.variants.some((variant) => variant?.id === set.variant_id)))) {
            unmatchedV2Sets += 1;
            continue;
          }
          hasSetsData = true;
          for (const key of priority) {
            const group = muscleGroup(key);
            if (group?.catalogMuscles?.some((muscle) => definition.primary_muscles.includes(muscle))) {
              bucket[key].sets += 1;
              bucket[key].hit = true;
            }
          }
        }
      }
    }

    return { days, bucket, hasSetsData, unmatchedV2Sets };
  }

  return { priority, w7: calc(7), w14: calc(14) };
}

// ---------- Tagesmodell ----------
function gymSummary(gym) {
  return [
    `${loggedSets(gym).length} Sätze`,
    toNumber(gym.volume_kg) ? `${fmtNum(gym.volume_kg, 0)} kg` : null,
    toNumber(gym.RPE) ? `RPE ${fmtNum(gym.RPE)}` : null,
  ].filter(Boolean).join(", ");
}

function rideSummary(ride) {
  return [
    toNumber(ride.duration_min) ? `${fmtNum(ride.duration_min, 0)} min` : null,
    toNumber(ride.NP_W) ? `${fmtNum(ride.NP_W, 0)} W NP` : null,
    toNumber(ride.RPE) ? `RPE ${fmtNum(ride.RPE)}` : null,
  ].filter(Boolean).join(", ");
}

function buildDay(iso, dash, data, savedPlan, ready, todayIso, failed) {
  const template = dash?.training_day?.template;
  const display = displayDay(template, savedPlan, data, ready);
  const { done, plan } = display;

  // Ist etwas erledigt, zaehlt das Ist, sonst der Plan
  const day = {
    iso, data: data || {}, ...display,
    isToday: iso === todayIso,
    isFuture: iso > todayIso,
    hasOverride: !!dash?.override,
  };

  day.title ||= failed ? "Plan nicht verfügbar" : ready && dash ? "Kein Training geplant" : "Plan wird geladen …";

  if (done) day.state = "Erledigt";
  else if (day.isToday) day.state = plan.rest || template?.type === "Optional" ? "Heute, optional" : "Heute";
  else if (day.isFuture) day.state = plan.rest ? "Geplant, optional" : "Geplant";
  else day.state = plan.rest || !(plan.gym || plan.ride) ? "Kein Training erfasst" : "Nicht erfasst";
  return day;
}

// ---------- Bausteine ----------
function DayHero({ day, override, onStartEntry, onShiftDay, onOpenDailyPlan, canEditPlan }) {
  const swipe = useSwipe(onShiftDay);
  const [openNotes, setOpenNotes] = useState(null); // Datum des ausgeklappten Hinweises
  const summary = [day.gymDone && gymSummary(day.data.gym), day.rideDone && rideSummary(day.data.ride)].filter(Boolean);
  const start = (focus) => onStartEntry?.(day.iso, focus);
  const actions = [];
  if (!day.isFuture) {
    if (day.ride || (!day.gym && !day.ride)) actions.push([day.rideDone ? "Fahrt bearbeiten" : "Fahrt erfassen", "ride"]);
    if (day.gym || (!day.gym && !day.ride)) actions.push([day.gymDone ? "Gym bearbeiten" : "Gym erfassen", "gym"]);
  }
  return (
    <section className="hero" aria-live="polite" {...swipe}>
      <HeroShapes gym={day.gym} ride={day.ride} gymDone={day.gymDone} rideDone={day.rideDone} />
      <p className="hero-state">{day.state}</p>
      <div className="hero-text">
        <h2>{day.title}</h2>
        {summary.map((s) => <p key={s}>{s}</p>)}
        {!day.done && day.details.map((detail) => <p key={detail}>{detail}</p>)}
        {!day.done && day.notes ? <button type="button" className="hero-notes" aria-expanded={openNotes === day.iso} onClick={() => setOpenNotes(openNotes === day.iso ? null : day.iso)}>{day.notes}</button> : null}
        {day.done && day.planTitle && !day.title.startsWith(day.planTitle) ? <p>Geplant war: {day.planTitle}</p> : null}
        {override ? <p className="notice">Plananpassung ({override.type}): {override.notes || "aktiv"}</p> : null}
        {actions.length ? (
          <div className="hero-actions">
            {actions.map(([label, focus], i) => (
              <button key={focus} type="button" className={i ? "secondary" : "primary"} onClick={() => start(focus)}>{label}</button>
            ))}
          </div>
        ) : null}
        {canEditPlan ? <button type="button" className="secondary wide" onClick={() => onOpenDailyPlan(day.iso)}>Plan bearbeiten</button> : null}
      </div>
    </section>
  );
}

function MorningBlock({ day, onStartEntry }) {
  const d = day.data;
  const facts = [
    ["Schlaf", toNumber(d.sleep_h) ? `${fmtNum(d.sleep_h, 2)} h` : null],
    ["Gewicht", toNumber(d.morning_weight_kg) ? `${fmtNum(d.morning_weight_kg, 1, 1)} kg` : null],
    ["Stress", d.stress],
    ["Energie", d.morning_check?.energy],
    ["Muskelkater", d.morning_check?.soreness],
    ["Beschwerden", d.morning_check?.discomfort],
  ].filter(([, v]) => v);
  if (!facts.length && day.isFuture) return null;

  return (
    <section className="block">
      <h2>Morgenwerte</h2>
      <div className="block-body">
        {facts.length ? (
          <dl className="facts">
            {facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        ) : (
          <>
            <p className="quiet">Für diesen Tag sind keine Morgenwerte erfasst.</p>
            <button type="button" className="secondary wide" onClick={() => onStartEntry?.(day.iso, "morning")}>Morgenwerte erfassen</button>
          </>
        )}
      </div>
    </section>
  );
}

function MixedMorningBlock({ date, today, actuals, loaded, onStartEntry }) {
  if (!loaded) return null;
  if (actuals.length > 1) return <p className="notice is-error" role="alert">
    Morgenwerte nicht angezeigt: Für diesen Tag liegen mehrere Trainingseinträge vor.
  </p>;
  const entry = actuals[0];
  const data = entry?.source === "v2" ? entry.data.observations : entry?.data;
  if (data != null && (typeof data !== "object" || Array.isArray(data))) return <p className="notice is-error" role="alert">
    Morgenwerte konnten nicht dargestellt werden.
  </p>;
  return <MorningBlock day={{ iso: date, data: data || {}, isFuture: date > today }} onStartEntry={onStartEntry} />;
}

function CollapsibleStrengthProgression({ getJson, date }) {
  const [open, setOpen] = useState(false);
  return <details className="block" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Kraftverlauf anzeigen</summary>
    {open ? <StrengthProgression getJson={getJson} date={date} /> : null}
  </details>;
}

function RideBlock({ analytics }) {
  const { a7, a30, weeklyTarget, driftTarget } = analytics;
  const rows = [
    ["Fahrten", weeklyTarget != null ? `${a7.count} von ${weeklyTarget}` : a7.count, a30.count],
    ["Dauer", fmtDuration(a7.totalMin), fmtDuration(a30.totalMin)],
    ["NP im Schnitt", a7.npAvg != null ? `${fmtNum(a7.npAvg, 0)} W` : "–", a30.npAvg != null ? `${fmtNum(a30.npAvg, 0)} W` : "–"],
    ["Pulsdrift", a7.driftAvg != null ? `${fmtNum(a7.driftAvg)} %` : "–", a30.driftAvg != null ? `${fmtNum(a30.driftAvg)} %` : "–"],
    ["RPE", fmtNum(a7.rpeAvg), fmtNum(a30.rpeAvg)],
  ];
  const isDriftHigh = driftTarget != null && a7.driftAvg != null && a7.driftAvg > driftTarget;
  return (
    <section className="block">
      <h2>Rad</h2>
      <table className="plain-table">
        <thead><tr><th scope="col"><span className="sr-only">Kennzahl</span></th><th scope="col">7 Tage</th><th scope="col">30 Tage</th></tr></thead>
        <tbody>
          {rows.map(([label, week, month]) => <tr key={label}><th scope="row">{label}</th><td>{week}</td><td>{month}</td></tr>)}
        </tbody>
      </table>
      {isDriftHigh ? <p className="notice">Die Pulsdrift liegt über dem Ziel von {fmtNum(driftTarget)} %.</p> : null}
    </section>
  );
}

function SetsBlock({ weakpoints, approximate = false }) {
  const { priority, w7, w14 } = weakpoints;
  return (
    <section className="block">
      <h2>Sätze der letzten 7 Tage</h2>
      <ul className="sets-list">
        {priority.map((k) => {
          const n = w7.bucket[k]?.sets ?? 0;
          const group = muscleGroup(k);
          return (
            <li key={k}>
              <span>{group?.label || k}</span>
              {group ? (
                <>
                  <span className="marks" aria-hidden="true">{Array.from({ length: Math.min(n, 14) }, (_, i) => <i key={i} />)}</span>
                  <strong title={`${approximate ? "Näherungsweise " : ""}${w14.bucket[k]?.sets ?? 0} in 14 Tagen`}>
                    {approximate ? `~${n}` : n}
                  </strong>
                </>
              ) : <span className="quiet sets-unknown">noch nicht zugeordnet</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MixedSets({ getJson, date, training }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    Promise.all([
      loadTimelineRange(getJson, "actual", addDaysIso(date, -13), date),
      getJson("/exercises").then((value) => {
        if (!Array.isArray(value?.catalog?.exercises)) throw new Error("Ungültiger Übungskatalog.");
        return { catalog: value.catalog.exercises };
      }).catch((error) => ({ catalog: [], catalogError: String(error?.message || error) })),
    ]).then(
      ([items, catalog]) => { if (active) setResult({ date, getJson, items, ...catalog }); },
      (error) => { if (active) setResult({ date, getJson, error: String(error?.message || error) }); },
    );
    return () => { active = false; };
  }, [getJson, date]);
  const current = result?.date === date && result.getJson === getJson ? result : null;
  if (!current) return <p>Satzstatistik wird geladen …</p>;
  if (current.error) return <p className="notice is-error" role="alert">Satzstatistik nicht geladen: {current.error}</p>;
  const weakpoints = computeWeakpoints(current.items, date, training, current.catalog);
  return <>
    <SetsBlock weakpoints={weakpoints} approximate />
    <p className="quiet">Nur Sätze mit Wiederholungen. Näherungsweise Zuordnung: v1 anhand der Übungsnamen,
      v2 anhand expliziter IDs und grober Hauptmuskelgruppen im aktuellen Katalog.
      Nicht alle Zielgruppen sind dort unterscheidbar.</p>
    {weakpoints.w14.unmatchedV2Sets ? <p className="notice">
      {weakpoints.w14.unmatchedV2Sets} v2-Sätze in 14 Tagen konnten keiner Katalogübung zugeordnet werden und fehlen.
    </p> : null}
    {current.catalogError ? <p className="notice is-error" role="alert">
      Übungskatalog nicht geladen: {current.catalogError}
    </p> : null}
  </>;
}

function RecentSessions({ actuals }) {
  const rows = actuals
    .filter((e) => entryData(e).gym?.done || entryData(e).ride?.done)
    .sort((a, b) => String(entryDate(b)).localeCompare(String(entryDate(a))))
    .slice(0, 6);
  if (!rows.length) return null;
  return (
    <section className="block desktop-only">
      <h2>Letzte Einheiten</h2>
      <table className="plain-table recent-table">
        <thead><tr><th scope="col">Tag</th><th scope="col">Einheit</th><th scope="col">Umfang</th></tr></thead>
        <tbody>
          {rows.map((e) => {
            const { gym, ride } = entryData(e);
            const iso = entryDate(e);
            return (
              <tr key={e.id ?? iso}>
                <td>{fmtWeekdayShort(iso)} {fmtShortDate(iso)}</td>
                <th scope="row">
                  <span className="with-shape">
                    <Shapes gym={!!gym?.done} ride={!!ride?.done} gymDone rideDone size={14} />
                    {[gym?.done && (gym.session_type || "Gym"), ride?.done && (ride.type || "Fahrt")].filter(Boolean).join(" und ")}
                  </span>
                </th>
                <td>{[gym?.done && gymSummary(gym), ride?.done && rideSummary(ride)].filter(Boolean).join(" / ")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function PhaseBlock({ training, date, onOpenPlan }) {
  const macro = training?.macro_phase;
  if (!macro) return null;
  const prog = training.macro_phase_progress;
  const pct = Math.max(0, Math.min(100, toNumber(prog?.pct) ?? 0));
  const next = (Array.isArray(training.milestones) ? training.milestones : [])
    .filter((m) => m?.date && m.date >= date)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  return (
    <section className="block">
      <button type="button" className="link-row" onClick={onOpenPlan}>
        <span><strong>{macro.name}</strong>{next ? <small>Noch {daysBetweenIso(date, next.date)} Tage bis {next.label}</small> : null}</span>
        <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2l6 6-6 6" /></svg>
        <span className="bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
      </button>
    </section>
  );
}

// Laedt eine Ressource und verwirft veraltete Antworten
function useResource(getJson, path) {
  const [state, setState] = useState({ path: null, data: null, error: "" });
  useEffect(() => {
    if (!path) return undefined;
    let alive = true;
    getJson(path)
      .then((data) => alive && setState({ path, data, error: "" }))
      .catch((e) => alive && setState({ path, data: null, error: String(e?.message || e), errorCode: e?.code }));
    return () => { alive = false; };
  }, [getJson, path]);
  const loading = !!path && state.path !== path;
  return { data: !path || loading ? null : state.data, loading, error: !path || loading ? "" : state.error,
    errorCode: !path || loading ? null : state.errorCode };
}

// ---------- Main ----------
export default function HomeDashboard({ getJson, date, initialDate, onOpenCheckin, onStartEntry, onOpenPlan, onOpenDailyPlan, onOpenV2, onOpenHistory }) {
  const [viewDate, setViewDate] = useState(initialDate || date);
  const [weightRange, setWeightRange] = useState("30");

  const week = useTrainingWeek(getJson, viewDate);
  const checkin = useResource(getJson, `/checkin/status?date=${encodeURIComponent(viewDate)}`);
  const actualsRes = useResource(getJson, "/actuals?limit=120&offset=0");
  const mixed = [actualsRes.errorCode, week.errorCode, week.dailyErrorCode].includes("SESSION_V2_UPGRADE_REQUIRED");
  const mixedQuery = mixed ? "&include_sessions_v2=1" : "";
  const summary = useResource(getJson, `/nutrition/summary?date=${encodeURIComponent(date)}${mixedQuery}`);
  const weight = useResource(getJson, `/weight/series?end=${encodeURIComponent(date)}&days=${encodeURIComponent(weightRange)}${mixedQuery}`);
  const sessionSummary = useResource(getJson, mixed ? `/training/session-summary?end=${encodeURIComponent(date)}` : null);

  const actuals = useMemo(() => normalizeActualsResponse(actualsRes.data), [actualsRes.data]);
  const entryByDate = useMemo(() => actualsByDate(week.actuals), [week.actuals]);

  const trainingToday = week.byDate[date] || null;
  const trainingView = week.byDate[viewDate] || null;
  const training = trainingToday || trainingView;

  const rideAnalytics = useMemo(() => computeRideAnalytics(actuals, date, training), [actuals, date, training]);
  const weakpoints = useMemo(() => computeWeakpoints(actuals, date, training), [actuals, date, training]);

  const days = week.dates.map((iso) => buildDay(
    iso, week.byDate[iso], entryByDate.get(iso), week.plans?.[iso], !!week.plans,
    date, !!(week.error || week.dailyError),
  ));
  const day = days.find((d) => d.iso === viewDate) || days[0];

  const errors = [
    week.error && `Wochenplan (${week.error})`,
    week.dailyError && `Tagespläne (${week.dailyError})`,
    actualsRes.error && `Trainingsdaten (${actualsRes.error})`,
    summary.error && `Ernährung (${summary.error})`,
    weight.error && `Gewicht (${weight.error})`,
  ].filter(Boolean);

  const goals = {
    cycle_max_kg: training?.cycle_goal?.targets?.weight_kg_max,
    aspirational_kg: training?.cycle_goal?.targets?.aspirational_weight_kg,
    long_term_kg: training?.long_term_weight_goal_kg,
  };

  const shiftWeek = (n) => setViewDate(addDaysIso(viewDate, n * 7));

  const rangeToggle = (
    <div className="segmented" role="group" aria-label="Zeitraum für das Gewicht">
      {WEIGHT_RANGES.map((r) => (
        <button key={r.key} type="button" aria-label={r.name} aria-pressed={r.key === weightRange} onClick={() => setWeightRange(r.key)}>{r.label}</button>
      ))}
    </div>
  );

  if (mixed) {
    return <SessionWeek getJson={getJson} date={date} initialDate={viewDate}
      onDateChange={setViewDate}
      onOpenV2={onOpenV2} onOpenHistory={onOpenHistory} onOpenDailyPlan={onOpenDailyPlan} onStartEntry={onStartEntry}
      dashboard={({ date: selectedDate, actuals: selectedActuals, loaded }) => <div className="home-side">
        {summary.error || weight.error || sessionSummary.error ? <p className="notice is-error" role="alert">
          Nicht geladen: {[summary.error && `Ernährung (${summary.error})`, weight.error && `Gewicht (${weight.error})`,
            sessionSummary.error && `Training (${sessionSummary.error})`].filter(Boolean).join(", ")}.
        </p> : null}
        <div className="home-first">
          <MixedMorningBlock date={selectedDate} today={date} actuals={selectedActuals} loaded={loaded} onStartEntry={onStartEntry} />
          {weight.data ? <WeightChart points={weight.data.points || []} actions={rangeToggle} goals={goals} /> : null}
        </div>
        <MacroTrafficLight summary={summary.data} onLog={onStartEntry ? () => onStartEntry(date, "food") : null} />
        <CheckInCard date={viewDate} status={checkin.data} loading={checkin.loading} error={checkin.error} onOpen={() => onOpenCheckin?.(viewDate)} />
        <PhaseBlock training={training} date={date} onOpenPlan={onOpenPlan} />
        {sessionSummary.data ? <MixedTrainingAnalytics data={sessionSummary.data} /> : null}
        <CollapsibleStrengthProgression getJson={getJson} date={date} />
        <MixedSets getJson={getJson} date={date} training={training} />
      </div>} />;
  }

  return (
    <div className="home">
      <div className="page-head">
        <h1><span className="wide-only">{fmtWeekday(viewDate)}, </span><span className="narrow-only">{fmtWeekdayShort(viewDate)}, </span>{fmtDayMonth(viewDate)}</h1>
        <div className="week-nav">
          {viewDate !== date ? <button type="button" className="text-button" onClick={() => setViewDate(date)}>Heute</button> : null}
          <WeekArrow direction={-1} className="icon-button wide-only" onClick={() => shiftWeek(-1)} />
          <WeekArrow direction={1} className="icon-button wide-only" onClick={() => shiftWeek(1)} />
        </div>
      </div>

      {errors.length ? <p className="notice is-error" role="alert">Nicht geladen: {errors.join(", ")}. Lade die Seite neu, um es noch einmal zu versuchen.</p> : null}

      <WeekStrip days={days} viewDate={viewDate} onPick={setViewDate} onShiftWeek={shiftWeek} />

      <div className="home-columns">
        <div className="home-main">
          <DayHero day={day} override={trainingView?.override} onStartEntry={onStartEntry} onShiftDay={(n) => setViewDate(addDaysIso(viewDate, n))}
            onOpenDailyPlan={onOpenDailyPlan} canEditPlan={!!onOpenDailyPlan && !!week.plans && !day.done} />
          <RecentSessions actuals={actuals} />
          {actualsRes.data ? (
            <div className="home-training">
              <SetsBlock weakpoints={weakpoints} />
              <RideBlock analytics={rideAnalytics} />
            </div>
          ) : null}
        </div>
        <div className="home-side">
          <div className="home-first">
            {actualsRes.data ? <MorningBlock day={day} onStartEntry={onStartEntry} /> : null}
            {!weight.data ? (weight.loading ? <p className="quiet">Gewicht wird geladen …</p> : null) : <WeightChart points={weight.data.points || []} actions={rangeToggle} goals={goals} />}
          </div>
          <MacroTrafficLight summary={summary.data} planTargets={trainingToday?.nutrition?.targets} onLog={onStartEntry ? () => onStartEntry(date, "food") : null} />
          <CheckInCard date={viewDate} status={checkin.data} loading={checkin.loading} error={checkin.error} onOpen={() => onOpenCheckin?.(viewDate)} />
          <PhaseBlock training={training} date={date} onOpenPlan={onOpenPlan} />
        </div>
      </div>
    </div>
  );
}

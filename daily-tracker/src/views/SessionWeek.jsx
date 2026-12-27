import React, { useState } from "react";
import { addDaysIso, fmtDayMonth, fmtWeekday, fmtWeekdayShort } from "../helpers/format.js";
import { classifySession } from "../helpers/sessions.js";
import { displaySessions } from "../helpers/mixedDayDisplay.js";
import { useSessionWeek } from "../hooks/useSessionWeek.js";
import DayHero from "../components/DayHero.jsx";
import WeekStrip, { WeekArrow } from "../components/WeekStrip.jsx";

export default function SessionWeek({ getJson, date, initialDate, onDateChange, onOpenDailyPlan, onStartEntry, onEditLegacy, dashboard, mainExtras, sharedWeek, onRetry }) {
  const [anchor, setAnchor] = useState(initialDate || date);
  const [version, setVersion] = useState(0);
  const localWeek = useSessionWeek(getJson, anchor, version, !sharedWeek);
  const week = sharedWeek
    ? sharedWeek.dates[0] === localWeek.dates[0] ? sharedWeek : { ...localWeek, data: null, error: "", loading: true }
    : localWeek;
  const selectDate = (next) => {
    setAnchor(next);
    onDateChange?.(next);
  };
  const shiftWeek = (weeks) => selectDate(addDaysIso(anchor, weeks * 7));
  const shiftDay = (days) => selectDate(addDaysIso(anchor, days));

  const days = week.dates.map((iso) => {
    const plans = week.data?.plans.filter((item) => item.date === iso) || [];
    const actuals = week.data?.actuals.filter((item) => item.date === iso) || [];
    const rawTemplate = week.data?.byDate[iso]?.training_day?.template;
    const template = rawTemplate?.type || rawTemplate?.session ? rawTemplate : null;
    const sessions = displaySessions(plans, actuals, template).map((session) => {
      if (session.state !== "Geplant") return session;
      return { ...session,
        state: iso === date ? "Heute" : iso < date ? "Nicht erfasst" : "Geplant",
        action: iso === date ? "Training starten" : iso < date ? "Nachtragen" : "Plan bearbeiten",
      };
    });
    const recorded = sessions.filter((session) => session.actual);
    const planned = displaySessions(plans, [], template);
    const differentPlans = recorded.length ? planned.filter((plan) =>
      !sessions.some((session) => session.sport === plan.sport && session.title === plan.title)) : [];
    const notes = plans.length
      ? plans.flatMap((item) => [item.data?.plan_notes, item.data?.notes,
        ...(Array.isArray(item.data?.sessions) ? item.data.sessions.map((session) => session?.rationale) : [])])
      : [template?.notes];
    const override = week.data?.byDate[iso]?.override;
    const rest = !sessions.length && (plans.length > 0 || classifySession(template).rest);
    const gym = sessions.filter((session) => session.sport === "gym" && session.shape !== "free");
    const ride = sessions.filter((session) => session.sport === "ride" && session.shape !== "free");
    const other = sessions.filter((session) => session.sport === "other" && session.shape !== "free");
    return {
      iso, plans, actuals, sessions, rest, isToday: iso === date,
      notes: [...new Set(notes.filter((note) => typeof note === "string" && note.trim()))],
      plannedWas: differentPlans.map((plan) => plan.title).join(" und "),
      override: override && typeof override === "object" ? override : null,
      isFuture: iso > date,
      gym: gym.length > 0, gymDone: gym.some((session) => session.shape === "filled"),
      ride: ride.length > 0, rideDone: ride.some((session) => session.shape === "filled"),
      other: other.length > 0, otherDone: other.some((session) => session.shape === "filled"),
      title: week.error ? "Daten nicht verfügbar" : !week.data ? "Plan wird geladen …"
        : sessions[0]?.title || (rest ? "Ruhetag" : "Nichts geplant"),
      state: sessions.map((session) => session.state).filter(Boolean).join(", "),
    };
  });
  const selected = days.find((day) => day.iso === anchor);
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
          {week.loading ? <p>Woche wird geladen …</p> : null}
          {week.error ? <p className="notice is-error" role="alert">Woche konnte nicht geladen werden: {week.error}</p> : null}
          {week.error ? <button type="button" className="secondary"
            onClick={() => sharedWeek ? onRetry?.() : setVersion((value) => value + 1)}>Woche erneut laden</button> : null}
          {week.data && selected ? <DayHero day={selected} onStartEntry={onStartEntry} onEditLegacy={onEditLegacy}
            onShiftDay={shiftDay} onOpenDailyPlan={onOpenDailyPlan} canEditPlan={selected.plans.length > 0} /> : null}
          {mainExtras}
        </div>
        {typeof dashboard === "function"
          ? dashboard({ date: anchor, actuals: selected?.actuals || [], loaded: !!week.data })
          : dashboard}
      </div>
    </div>
  );
}

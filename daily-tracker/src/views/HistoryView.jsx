// src/HistoryView.jsx
import React, { forwardRef, useEffect, useState } from "react";
import DailyCard from "./DailyCard.jsx";
import { Shapes } from "../components/Shape.jsx";
import { fmtDayMonth, fmtMonthYear } from "../helpers/format.js";
import { entryData, entryDate } from "../helpers/sessions.js";

const FILTERS = [
  { key: "all", label: "Alle" },
  { key: "gym", label: "Gym" },
  { key: "ride", label: "Rad" },
];

const HistoryView = forwardRef(function HistoryView(
  {
    historyItems,
    historyLoading,
    historyError,
    historyHasMore,
    onLoadMore,
    onEditEntry,
    onDeleteEntry,
    onStartFromSavedPlan,
    getJson,
    planDate,
  },
  ref
) {
  const [dayPlan, setDayPlan] = useState(null);
  const [filter, setFilter] = useState("all");
  useEffect(() => {
    if (!getJson || !planDate) return;

    let active = true;
    getJson(`/daily-plans/${encodeURIComponent(planDate)}`)
      .then(({ plan }) => {
        if (plan !== null && (plan?.version !== "DAY_PLAN v1" || plan.date !== planDate)) {
          throw new Error("Invalid day plan");
        }
        if (active) setDayPlan({ date: planDate, plan });
      })
      .catch(() => {
        if (active) setDayPlan({ date: planDate, failed: true });
      });

    return () => { active = false; };
  }, [getJson, planDate]);

  const result = dayPlan?.date === planDate ? dayPlan : null;
  const plan = result?.plan;
  const actuals = historyItems.find((entry) => (entry.date ?? entry.data?.date) === planDate);
  const actualData = entryData(actuals);
  const trainingDone = !!actualData.gym?.done || !!actualData.ride?.done;

  // Nach Monat gliedern, Reihenfolge des Backends beibehalten
  const months = [];
  for (const entry of historyItems) {
    if (filter !== "all" && !entryData(entry)[filter]?.done) continue;
    const label = fmtMonthYear(entryDate(entry)) || "Ohne Datum";
    const last = months[months.length - 1];
    if (last?.label === label) last.entries.push(entry);
    else months.push({ label, entries: [entry] });
  }

  return (
    <section className="page" ref={ref}>
      <div className="page-head"><h1>Verlauf</h1></div>

      <div className="segmented history-filter" role="group" aria-label="Verlauf filtern">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" aria-pressed={f.key === filter} onClick={() => setFilter(f.key)}>{f.label}</button>
        ))}
      </div>

      {result?.failed && (
        <p className="notice is-error">Der Tagesplan konnte nicht geladen werden.</p>
      )}

      {plan && !trainingDone && (
        <article className="planned-card">
          <div className="block-head">
            <h2>{fmtDayMonth(plan.date)}</h2>
            <span>Geplant</span>
          </div>
          {plan.gym?.planned && <p className="with-shape"><Shapes gym />{plan.gym.session_type}</p>}
          {plan.ride?.planned && (
            <p className="with-shape"><Shapes ride />{[plan.ride.type, plan.ride.targets?.duration_min && `${plan.ride.targets.duration_min} min`].filter(Boolean).join(", ")}</p>
          )}
          {!plan.gym?.planned && !plan.ride?.planned && <p>Ruhetag</p>}
          {plan.plan_notes && <p className="quiet">{plan.plan_notes}</p>}
          <button
            type="button"
            className="primary wide"
            disabled={historyLoading || !!historyError}
            onClick={() => onStartFromSavedPlan(plan, actuals)}
          >
            Ist-Daten erfassen
          </button>
        </article>
      )}

      {months.map((month) => (
        <section className="block" key={month.label}>
          <h2>{month.label}</h2>
          <div className="daily-list">
            {month.entries.map((entry) => (
              <DailyCard
                key={entry.id}
                entry={entry}
                onEdit={plan && entry.id === actuals?.id
                  ? () => onStartFromSavedPlan(plan, entry, true)
                  : onEditEntry}
                onDelete={onDeleteEntry}
              />
            ))}
          </div>
        </section>
      ))}

      {!historyLoading && !historyError && !months.length && (
        <p className="quiet">{historyItems.length ? "In den geladenen Tagen gibt es keine passende Einheit." : "Noch keine Tage erfasst."}</p>
      )}

      {historyLoading && <p className="quiet">Verlauf wird geladen …</p>}

      {historyError && (
        <p className="notice is-error">
          Der Verlauf konnte nicht geladen werden ({String(historyError.message || "unbekannter Fehler")}).
        </p>
      )}

      {!historyLoading && historyHasMore && (
        <button
          type="button"
          className="secondary wide"
          onClick={onLoadMore}
        >
          Ältere Tage laden
        </button>
      )}

      {!historyLoading && !historyHasMore && historyItems.length > 0 && (
        <p className="quiet">Alle Tage sind geladen.</p>
      )}
    </section>
  );
});

export default HistoryView;

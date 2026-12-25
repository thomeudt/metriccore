import React from "react";
import { fmtNum, fmtRange, toNumber } from "../helpers/format.js";
import { macroStatus } from "../helpers/macros.js";

const ROWS = [
  { key: "P", target: "protein_g", label: "Protein", kcal: 4 },
  { key: "C", target: "carbs_g", label: "Kohlenhydrate", kcal: 4 },
  { key: "F", target: "fat_g", label: "Fett", kcal: 9 },
];

const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every((n) => toNumber(n) > 0);

// Zielbereich aus dem Tagesplan. Nur ohne Plan gilt der feste Wert aus dem Backend.
function targetRange(planTargets, fallback, key) {
  if (isRange(planTargets?.[key])) return planTargets[key].map(Number);
  const n = toNumber(fallback?.[key]);
  return n ? [n, n] : null;
}

function rangeText([min, max], unit) {
  return min === max ? `${fmtNum(min, 0)} ${unit}` : fmtRange([min, max], unit);
}

export default function MacroTrafficLight({ summary, planTargets, onLog }) {
  if (!summary) return null;
  const { today, week_avg: week } = summary;
  const rows = ROWS.map((r) => ({
    ...r,
    value: toNumber(today?.[r.key]),
    range: targetRange(planTargets, summary.targets, r.target),
  })).filter((r) => r.range);
  const kcal = toNumber(today?.kcal);
  const kcalRange = [0, 1].map((i) => rows.reduce((sum, r) => sum + r.range[i] * r.kcal, 0));
  const isLogged = week?.counts
    ? kcal !== null || rows.some((r) => r.value !== null)
    : kcal > 0 || rows.some((r) => r.value > 0);
  const weekDays = week?.days_count || 0;

  return (
    <section className="block">
      <h2>Ernährung heute</h2>
      <div className="block-body">
        {isLogged ? (
          <ul className="macro-list">
            {rows.map((r) => (
              <li key={r.key}>
                <div className="macro-head">
                  <span>{r.label} <small>{r.value === null ? "Nicht erfasst" : macroStatus(r.key, r.value, r.range)}</small></span>
                  <strong>{fmtNum(r.value, 0)} <small>von {rangeText(r.range, "g")}</small></strong>
                </div>
                {r.value !== null ? <div className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (r.value / r.range[0]) * 100)}%` }} /></div> : null}
              </li>
            ))}
            <li className="macro-head">
              <span>Energie</span>
              <strong>{fmtNum(kcal, 0)} <small>von {rangeText(kcalRange, "kcal")}</small></strong>
            </li>
          </ul>
        ) : (
          <p className="quiet">
            Heute noch nichts erfasst. Ziel: {rows.map((r) => `${rangeText(r.range, "g")} ${r.label}`).join(", ")}.
          </p>
        )}
        {weekDays > 0 ? (
          <p className="quiet">
            Schnitt der letzten Woche: {fmtNum(week.P, 0)} g Protein{week.counts ? ` (${week.counts.P} Tage)` : ""},{" "}
            {fmtNum(week.C, 0)} g Kohlenhydrate{week.counts ? ` (${week.counts.C} Tage)` : ""},{" "}
            {fmtNum(week.F, 0)} g Fett{week.counts ? ` (${week.counts.F} Tage)` : ""}.
            {!week.counts ? ` Aus ${weekDays} ${weekDays === 1 ? "erfasstem Tag" : "erfassten Tagen"}.` : ""}
          </p>
        ) : null}
        {onLog ? <button type="button" className="secondary wide" onClick={onLog}>Mahlzeit erfassen</button> : null}
      </div>
    </section>
  );
}

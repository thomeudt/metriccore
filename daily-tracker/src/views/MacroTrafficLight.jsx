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
    value: toNumber(today?.[r.key]) ?? 0,
    range: targetRange(planTargets, summary.targets, r.target),
  })).filter((r) => r.range);
  const kcal = toNumber(today?.kcal) ?? 0;
  const kcalRange = [0, 1].map((i) => rows.reduce((sum, r) => sum + r.range[i] * r.kcal, 0));
  const isLogged = kcal > 0 || rows.some((r) => r.value > 0);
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
                  <span>{r.label} <small>{macroStatus(r.key, r.value, r.range)}</small></span>
                  <strong>{fmtNum(r.value, 0)} <small>von {rangeText(r.range, "g")}</small></strong>
                </div>
                <div className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (r.value / r.range[0]) * 100)}%` }} /></div>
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
            Schnitt aus {weekDays} {weekDays === 1 ? "erfassten Tag" : "erfassten Tagen"} der letzten Woche: {fmtNum(week.P, 0)} g Protein,{" "}
            {fmtNum(week.C, 0)} g Kohlenhydrate, {fmtNum(week.F, 0)} g Fett.
          </p>
        ) : null}
        {onLog ? <button type="button" className="secondary wide" onClick={onLog}>Mahlzeit erfassen</button> : null}
      </div>
    </section>
  );
}

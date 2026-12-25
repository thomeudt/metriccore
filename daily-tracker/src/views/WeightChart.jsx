import React, { useMemo, useState } from "react";
import { addDaysIso, daysBetweenIso, fmtDayMonth, fmtNum, fmtShortDate, toNumber } from "../helpers/format.js";

const W = 350;
const H = 168;
const TOP = 14;
const BOTTOM = 28;
const RIGHT = 8;

const GOALS = [
  { key: "cycle_max_kg", label: "Obergrenze" },
  { key: "aspirational_kg", label: "Ziel" },
  { key: "long_term_kg", label: "Langfristig" },
];

export default function WeightChart({ points = [], actions = null, goals = null }) {
  const [active, setActive] = useState(null);

  const data = useMemo(() => {
    const byDay = new Map();
    for (const p of Array.isArray(points) ? points : []) {
      const kg = toNumber(p?.weight_kg ?? p?.value ?? p?.weight ?? p?.kg ?? p?.y);
      const date = p?.date || p?.day || p?.x;
      if (kg > 0 && /^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) byDay.set(date, { date, kg });
    }
    return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [points]);

  // Ein fehlendes Ziel kommt als null oder 0 an und darf die Skala nicht stauchen
  const goalLines = GOALS.map((g) => ({ ...g, kg: toNumber(goals?.[g.key]) })).filter((g) => g.kg > 0);

  const latest = data[data.length - 1] ?? null;
  const shown = active ?? latest;

  if (!latest) {
    return (
      <section className="block">
        <div className="block-head"><h2>Gewicht</h2></div>
        <div className="block-body">{actions}<p className="quiet">In diesem Zeitraum gibt es keine Messung.</p></div>
      </section>
    );
  }

  const values = [...data.map((d) => d.kg), ...goalLines.map((g) => g.kg)];
  const span = Math.max(1.5, Math.max(...values) - Math.min(...values));
  const yMin = Math.min(...values) - span * 0.1;
  const yMax = Math.max(...values) + span * 0.1;
  const first = data[0].date;
  const days = Math.max(1, daysBetweenIso(first, latest.date));

  const x = (iso) => 5 + (daysBetweenIso(first, iso) / days) * (W - 5 - RIGHT);
  const y = (kg) => TOP + ((yMax - kg) / (yMax - yMin)) * (H - TOP - BOTTOM);
  const middle = addDaysIso(first, Math.round(days / 2));

  function pick(e) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setActive(data.reduce((a, b) => (Math.abs(x(b.date) - px) < Math.abs(x(a.date) - px) ? b : a)));
  }

  return (
    <section className="block">
      <div className="block-head">
        <h2>Gewicht</h2>
        <strong className="block-value">
          {active ? <small>{fmtDayMonth(shown.date)} </small> : null}{fmtNum(shown.kg, 1, 1)} kg
        </strong>
      </div>
      <div className="block-body">
        {actions}
        <svg
          className="weight-chart"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Gewicht vom ${fmtDayMonth(first)} bis ${fmtDayMonth(latest.date)}, zuletzt ${fmtNum(latest.kg, 1, 1)} Kilogramm.`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
        >
          {goalLines.map((g, i) => (
            <g key={g.key}>
              <line className="chart-goal" x1="0" x2={W} y1={y(g.kg)} y2={y(g.kg)} />
              <text x={i % 2 ? W : 0} y={y(g.kg) - 6} textAnchor={i % 2 ? "end" : "start"}>
                {g.label} {fmtNum(g.kg, 1, 1)} kg
              </text>
            </g>
          ))}
          <polyline className="chart-line" points={data.map((d) => `${x(d.date)},${y(d.kg)}`).join(" ")} />
          <circle className="chart-dot" cx={x(shown.date)} cy={y(shown.kg)} r="5" />
          <text className="chart-axis" x="0" y={H - 6}>{fmtShortDate(first)}</text>
          {days > 4 ? <text className="chart-axis" x={x(middle)} y={H - 6} textAnchor="middle">{fmtShortDate(middle)}</text> : null}
          {data.length > 1 ? <text className="chart-axis" x={W} y={H - 6} textAnchor="end">{fmtShortDate(latest.date)}</text> : null}
        </svg>
      </div>
    </section>
  );
}

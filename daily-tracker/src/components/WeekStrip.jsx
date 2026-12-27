import React from "react";
import { dayNumber, fmtDayMonth, fmtWeekday, fmtWeekdayShort } from "../helpers/format.js";
import { useSwipe } from "../hooks/useSwipe.js";
import { Shapes } from "./Shape.jsx";

export function WeekArrow({ direction, onClick, className }) {
  return (
    <button type="button" className={className} aria-label={direction < 0 ? "Vorige Woche" : "Nächste Woche"} onClick={onClick}>
      <svg viewBox="0 0 22 22" aria-hidden="true"><path d={direction < 0 ? "M14 3l-8 8 8 8" : "M8 3l8 8-8 8"} /></svg>
    </button>
  );
}

export default function WeekStrip({ days, viewDate, onPick, onShiftWeek }) {
  const swipe = useSwipe(onShiftWeek);
  return (
    <div className="week" role="group" aria-label="Woche" {...swipe}>
      <WeekArrow direction={-1} className="week-arrow" onClick={() => onShiftWeek(-1)} />
      {days.map((d) => (
        <button
          key={d.iso}
          type="button"
          className={`week-day ${d.isToday ? "is-today" : ""}`}
          aria-pressed={d.iso === viewDate}
          aria-label={`${fmtWeekday(d.iso)}, ${fmtDayMonth(d.iso)}: ${d.title}, ${d.state}`}
          onClick={() => onPick(d.iso)}
        >
          <span className="week-name">{fmtWeekdayShort(d.iso)}</span>
          <strong>{dayNumber(d.iso)}</strong>
          <Shapes gym={d.gym} ride={d.ride} other={d.other} gymDone={d.gymDone} rideDone={d.rideDone} otherDone={d.otherDone} />
          <span className="week-title">{d.title}</span>
        </button>
      ))}
      <WeekArrow direction={1} className="week-arrow" onClick={() => onShiftWeek(1)} />
    </div>
  );
}

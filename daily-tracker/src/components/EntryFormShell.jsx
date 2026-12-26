import React from "react";
import { fmtDayMonth, fmtWeekday, fmtWeekdayShort } from "../helpers/format.js";

const TABS = [
  { key: "morning", label: "Morgen" },
  { key: "gym", label: "Gym" },
  { key: "ride", label: "Rad" },
  { key: "food", label: "Essen" },
];

export default function EntryFormShell({ date, tab, onPickTab, onClose, saveStatus, extraTab, notices, children, sessionEditor = false }) {
  const tabs = extraTab ? [...TABS, { key: "other", label: "Weitere" }] : TABS;
  return (
    <div className={`page form-page is-${tab}${sessionEditor ? " session-entry" : ""}`}>
      <header className="form-head">
        <button type="button" className="icon-button" aria-label="Schließen" onClick={onClose}>
          <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M3 3l16 16M19 3L3 19" /></svg>
        </button>
        <h1>
          {date ? <><span className="wide-only">{fmtWeekday(date)}, </span>
            <span className="narrow-only">{fmtWeekdayShort(date)}, </span>{fmtDayMonth(date)}</> : "Tag erfassen"}
        </h1>
        <span className="save-state" role="status">{saveStatus}</span>
      </header>
      {notices}
      <div className="segmented form-tabs" role="group" aria-label="Bereich">
        {tabs.map((item) => (
          <button key={item.key} type="button" className="form-tab" aria-pressed={item.key === tab}
            onClick={() => onPickTab(item.key)}>{item.label}</button>
        ))}
      </div>
      {children}
    </div>
  );
}

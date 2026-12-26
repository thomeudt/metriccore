import React from "react";
import { actualGroups, fieldValue, planGroups } from "../helpers/sessionDayFields.js";
import ChoiceField from "./ChoiceField.jsx";

export default function SessionDayFields({ kind, day, onChange, readOnly = false, visibleGroups, expanded = false }) {
  const groups = kind === "plans" ? planGroups : actualGroups;
  return groups.filter(([title]) => !visibleGroups || visibleGroups.includes(title)).map(([title, fields]) => {
    let visibleFields = fields;
    if (kind === "actuals" && title === "Ergänzungen") {
      const [legacy, modern, ...rest] = fields;
      const oldValue = fieldValue(day, legacy[1], legacy[2]);
      const newValue = fieldValue(day, modern[1], modern[2]);
      const conflict = !oldValue.compatible || !newValue.compatible ||
        (oldValue.value != null && newValue.value != null && oldValue.value !== (newValue.value === "yes"));
      visibleFields = conflict ? fields : [
        oldValue.value != null ? ["Kreatin eingenommen", ...legacy.slice(1)] : modern,
        ...rest,
      ];
    }
    const renderField = ([name, path, type, max]) => {
        const { value, compatible } = fieldValue(day, path, type);
        const label = name;
        if (readOnly) {
          if (!compatible) return <p key={label}>{name}: Gespeichertes Format nicht darstellbar.</p>;
          if (value == null || value === "") return null;
          const display = type === "boolean" ? (value ? "Ja" : "Nein")
            : type === "taken" ? (value === "yes" ? "Ja" : "Nein") : String(value);
          return <p key={label}>{name}: {display}</p>;
        }
        if (!compatible) return <p key={label} role="alert">{label}: Gespeichertes Format kann hier nicht bearbeitet werden.</p>;
        if (type === "choice") return <ChoiceField key={label} label={label} options={max}
          value={value} onChange={(next) => onChange(path, next ?? null)} />;
        if (type === "boolean" || type === "taken") return (
          <label key={label}>{label}
            <select value={value == null ? "" : String(value)} onChange={(event) => {
              const next = event.target.value;
              onChange(path, !next ? null : type === "boolean" ? next === "true" : next);
            }}>
              <option value="">–</option>
              <option value={type === "boolean" ? "true" : "yes"}>Ja</option>
              <option value={type === "boolean" ? "false" : "no"}>Nein</option>
            </select>
          </label>
        );
        return (
          <label className="form-group" key={label}>{label}
            {type === "text" && (path[0] === "nutrition" || path.at(-1) === "day_notes" || path.at(-1) === "notes")
              ? <textarea rows="2" value={value ?? ""} onChange={(event) => onChange(path, event.target.value || null)} />
              : <input type={type} min={type === "number" ? "0" : undefined} max={max} step={type === "number" ? "any" : undefined}
              value={value ?? ""} onChange={(event) => onChange(path,
                event.target.value === "" ? null : type === "number" ? Number(event.target.value) : event.target.value)} />}
          </label>
        );
      };
    if (expanded && title === "Morgenwerte") {
      const standard = fields.filter(([, path]) => !path.at(-1).startsWith("bia_"));
      const body = fields.filter(([, path]) => path.at(-1).startsWith("bia_"));
      return <section className="form-section" key={title}>
        <h3>{title}</h3>
        <div className="form-grid">{standard.map(renderField)}</div>
        <details className="more"><summary>Körperanalyse</summary>
          <div className="form-grid">{body.map(renderField)}</div>
        </details>
      </section>;
    }
    const contents = <div className="form-grid">{visibleFields.map(renderField)}</div>;
    return expanded && ["Morgenwerte", "Ernährung", "Ergänzungen"].includes(title)
      ? <section className="form-section" key={title}><h3>{title}</h3>{contents}</section>
      : <details key={title}><summary>{title}</summary>{contents}</details>;
  });
}

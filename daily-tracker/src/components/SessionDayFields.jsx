import React from "react";
import { actualGroups, fieldValue, planGroups } from "../helpers/sessionDayFields.js";
import ChoiceField from "./ChoiceField.jsx";

export default function SessionDayFields({ kind, day, onChange, readOnly = false, visibleGroups, expanded = false }) {
  const groups = kind === "plans" ? planGroups : actualGroups;
  return groups.filter(([title]) => !visibleGroups || visibleGroups.includes(title)).map(([title, fields]) => {
    const contents = fields.map(([name, path, type, max]) => {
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
          <label key={label}>{label}
            <input type={type} min={type === "number" ? "0" : undefined} max={max} step={type === "number" ? "any" : undefined}
              value={value ?? ""} onChange={(event) => onChange(path,
                event.target.value === "" ? null : type === "number" ? Number(event.target.value) : event.target.value)} />
          </label>
        );
      });
    return expanded && ["Morgenwerte", "Ernährung", "Ergänzungen"].includes(title)
      ? <section className="form-section" key={title}><h3>{title}</h3>{contents}</section>
      : <details key={title}><summary>{title}</summary>{contents}</details>;
  });
}

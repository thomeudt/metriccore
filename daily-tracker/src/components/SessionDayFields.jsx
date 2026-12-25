import React from "react";
import { actualGroups, fieldValue, planGroups } from "../helpers/sessionDayFields.js";

export default function SessionDayFields({ kind, day, onChange }) {
  const groups = kind === "plans" ? planGroups : actualGroups;
  const prefix = kind === "plans" ? "Plan" : "Erfasst";
  return groups.map(([title, fields]) => (
    <details key={title}>
      <summary>{title}</summary>
      {fields.map(([name, path, type, max]) => {
        const { value, compatible } = fieldValue(day, path, type);
        const label = `${prefix} · ${name}`;
        if (!compatible) return <p key={label} role="alert">{label}: Gespeichertes Format kann hier nicht bearbeitet werden.</p>;
        if (type === "boolean" || type === "taken") return (
          <label key={label}>{label}
            <select value={value == null ? "" : String(value)} onChange={(event) => {
              const next = event.target.value;
              onChange(path, !next ? null : type === "boolean" ? next === "true" : next);
            }}>
              <option value="">Unbekannt</option>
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
      })}
    </details>
  ));
}

import React, { useEffect, useRef, useState } from "react";
import SetLogger from "./SetLogger.jsx";
import { loggerHistory } from "../helpers/sessionLoggerHistory.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import SessionSummary from "./SessionSummary.jsx";
import { sessionPlanSuggestions } from "../helpers/sessionPlanSuggestions.js";

function compatible(set) {
  const load = set.load;
  return typeof set.recorded_name === "string" && set.recorded_name.trim() &&
    (load == null || ((load.unit == null && load.value == null) ||
      (typeof load.unit === "string" && load.unit.toLowerCase() === "kg")));
}

function loggerSet(set, planned) {
  const min = planned?.reps?.min;
  const max = planned?.reps?.max;
  const reps = min == null ? "" : max != null && max !== min ? `${min}-${max}` : String(min);
  const load = planned?.load;
  return {
    exercise: set.recorded_name,
    exercise_id: set.exercise_id,
    variant_id: set.variant_id,
    personal_exercise_id: set.personal_exercise_id,
    planned_reps: reps,
    planned_load: typeof load?.value === "number" && typeof load.unit === "string" && load.unit.toLowerCase() === "kg" ? load.value : "",
    planned_rir: planned?.rir,
    reps: set.reps ?? "",
    load: set.load?.value ?? "",
    load_convention: set.load?.convention,
    load_label: set.load?.label,
    RIR: set.rir ?? "",
    tempo: set.tempo ?? planned?.tempo ?? "",
    rest_seconds: planned?.rest_seconds,
  };
}

export default function SessionSetLogger({ session, plannedSession, date, onUpdate, onSave, onNewId, onDraftChange,
  restSince, onRestStart, getJson, postJson, putJson }) {
  const undo = useRef([]);
  const [error, setError] = useState("");
  const [past, setPast] = useState({ date: null, entries: [], warning: "" });
  useEffect(() => {
    let active = true;
    loadTimelineRange(getJson, "actual", undefined, date)
      .then((items) => {
        const result = loggerHistory(items, date);
        if (active) setPast({ date, entries: result.entries, warning: result.ambiguous || result.incompatible
          ? "Mehrdeutige Einheiten oder nicht vergleichbare Lasten: Für betroffene Übungen gibt es keine historische Vorbelegung." : "" });
      })
      .catch(() => {
        if (active) setPast({ date, entries: [], warning: "Frühere Leistungen konnten nicht sicher geladen werden." });
      });
    return () => { active = false; };
  }, [date, getJson]);
  if (!session.sets.every(compatible)) {
    return <p className="notice">Der Satzlogger benötigt Übungsnamen und Lasten in kg.
      Bearbeite unklare oder anders bezeichnete Lasten in den Satzdetails.</p>;
  }
  if (past.date !== date) return <p className="quiet">Frühere Leistungen werden geladen …</p>;
  const suggestions = sessionPlanSuggestions(session.sets, plannedSession);
  const gym = { done: true, sets: session.sets.map((set, index) => loggerSet(set, suggestions[index])) };
  return (
    <>
    {error ? <p className="notice is-error" role="alert">{error}</p> : null}
    {past.warning ? <p className="notice" role="status">{past.warning}</p> : null}
    {plannedSession ? <details>
      <summary>Aktuellen Plan für diese Einheit ansehen</summary>
      <p className="quiet">Nur eindeutig zugeordnete Vorgaben erscheinen als Vorschläge im Satzlogger.</p>
      <SessionSummary session={plannedSession} planned />
    </details> : null}
    <SetLogger gym={gym} date={date} history={past.entries} requireExplicitValues v2Suggestions
      onDraftChange={onDraftChange}
      historicalLoadCompatible={(set, recent) => typeof set.load_convention === "string" &&
        set.load_convention.length > 0 && set.load_convention === recent?.load_convention &&
        (set.load_label ?? null) === (recent?.load_label ?? null)}
      currentLoadCompatible={() => true}
      getJson={getJson} postJson={postJson} putJson={putJson}
      restSince={restSince} onRestStart={onRestStart} onClose={onSave} onSetSaved={onSave}
      onNestedChange={(_path, _sets, operation) => {
        if (operation?.op !== "insert") return false;
        const id = onNewId();
        if (!id) return false;
        undo.current = [];
        const source = operation.set;
        onUpdate((sets) => {
          sets.splice(operation.index, 0, {
            set_id: id, recorded_name: source.exercise,
            ...(source.exercise_id != null ? { exercise_id: source.exercise_id } : {}),
            ...(source.variant_id != null ? { variant_id: source.variant_id } : {}),
            ...(source.personal_exercise_id != null ? { personal_exercise_id: source.personal_exercise_id } : {}),
          });
        });
      }}
      onActualsChange={(_section, _field, changes, index, metadata) => {
        const current = session.sets[index];
        if (metadata?.action === "undo") {
          const previous = undo.current.at(-1);
          if (!previous || !current || current.set_id !== previous.after.set_id ||
              ["reps", "load", "rir"].some((key) =>
                JSON.stringify(current[key]) !== JSON.stringify(previous.after[key]))) {
            setError("Der Satz wurde inzwischen geändert. Rückgängig ist nicht möglich; prüfe die Satzdetails.");
            return false;
          }
          onUpdate((sets) => {
            const target = sets[index];
            for (const key of ["reps", "load", "rir"]) {
              if (Object.hasOwn(previous.before, key)) target[key] = structuredClone(previous.before[key]);
              else delete target[key];
            }
          });
          undo.current.pop();
          setError("");
          return true;
        }
        const before = structuredClone(current);
        const after = structuredClone(current);
        if (Object.hasOwn(changes, "reps")) after.reps = changes.reps === "" ? null : changes.reps;
        if (Object.hasOwn(changes, "load")) {
          after.load = { ...after.load, value: changes.load === "" ? null : changes.load,
            ...(changes.load === "" ? {} : { unit: "kg" }) };
        }
        if (Object.hasOwn(changes, "RIR")) after.rir = changes.RIR === "" ? null : changes.RIR;
        onUpdate((sets) => {
          sets[index] = after;
        });
        undo.current.push({ before, after });
        setError("");
      }}
    />
    </>
  );
}

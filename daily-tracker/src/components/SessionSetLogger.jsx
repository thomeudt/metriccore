import React, { useEffect, useRef, useState } from "react";
import SetLogger from "./SetLogger.jsx";
import { loggerCompatible, loggerHistory } from "../helpers/sessionLoggerHistory.js";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import SessionSummary from "./SessionSummary.jsx";
import { sessionPlanSuggestions } from "../helpers/sessionPlanSuggestions.js";
import { readSessionDraft, writeSessionDraft } from "../helpers/sessionDraftStorage.js";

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
    tempo: typeof set.tempo === "string" && set.tempo.trim() ? set.tempo : planned?.tempo ?? "",
    rest_seconds: planned?.rest_seconds,
  };
}

export default function SessionSetLogger({ session, plannedSession, date, draftOwner, getRevision, busy, draftEditableWhileBusy, saveError, draftWarning, onUpdate, onSave, onNewId, onDraftChange, onDraftWritten, onOpenDetails,
  restSince, restSeconds, restAnnouncements, onRestStart, onRestExtend, onRestCancel, onActiveSetChange, getJson, postJson, putJson }) {
  const undo = useRef([]);
  const [error, setError] = useState("");
  const [stored, setStored] = useState(() => readSessionDraft(draftOwner, date, session.session_id));
  const [initialRevision] = useState(getRevision);
  const draftChangeRef = useRef(onDraftChange);
  const revisionConflict = stored.value != null && stored.value.revision !== initialRevision;
  const [storageError, setStorageError] = useState(stored.error);
  const [past, setPast] = useState({ date: null, entries: [], warning: "" });
  useEffect(() => { draftChangeRef.current = onDraftChange; }, [onDraftChange]);
  useEffect(() => {
    if (!revisionConflict) return undefined;
    draftChangeRef.current?.(true);
    return () => draftChangeRef.current?.(false);
  }, [revisionConflict]);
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
  const saved = stored.value;
  const savedDraftsValid = saved == null || (saved && typeof saved === "object" && !Array.isArray(saved) &&
    saved.drafts && typeof saved.drafts === "object" && !Array.isArray(saved.drafts) &&
    Object.entries(saved.drafts).every(([id, draft]) => session.sets.some((set) => set.set_id === id) &&
      draft && typeof draft === "object" && !Array.isArray(draft) &&
      Object.entries(draft).every(([key, value]) => ["reps", "load", "RIR"].includes(key) &&
        (value === "" || value == null || (typeof value === "number" && Number.isFinite(value))))));
  if (!savedDraftsValid || revisionConflict || (stored.error && stored.raw != null)) return <div>
    <p className="notice is-error" role="alert">{revisionConflict
      ? "Der lokale Satzentwurf passt nicht zur aktuellen Serverrevision oder enthält keine Revision."
      : "Der lokale Satzentwurf ist ungültig oder gehört nicht mehr zu dieser Einheit."}
      {" "}Sichere ihn, bevor du ihn verwirfst.</p>
    {storageError && <p className="notice is-error" role="alert">{storageError}</p>}
    <textarea readOnly aria-label="Lokaler Satzentwurf"
      value={stored.raw ?? JSON.stringify(saved, null, 2)} />
    <button type="button" className="secondary" onClick={() => {
      if (!window.confirm("Lokalen Satzentwurf endgültig verwerfen?")) return;
      const warning = writeSessionDraft(draftOwner, date, session.session_id, null);
      setStorageError(warning);
      if (!warning) setStored({ value: null, error: "" });
    }}>Lokalen Satzentwurf verwerfen</button>
  </div>;
  const suggestions = sessionPlanSuggestions(session.sets, plannedSession);
  const compatible = session.sets.filter(loggerCompatible);
  const gym = { done: true, sets: session.sets.flatMap((set, index) => loggerCompatible(set)
    ? [{ ...loggerSet(set, suggestions[index]), set_id: set.set_id }] : []) };
  const savedDrafts = stored.value?.drafts && typeof stored.value.drafts === "object" && !Array.isArray(stored.value.drafts)
    ? stored.value.drafts : {};
  const initialDrafts = Object.fromEntries(Object.entries(savedDrafts).filter(([id, draft]) => {
    const set = session.sets.find((item) => item.set_id === id);
    if (!set || !draft || typeof draft !== "object") return false;
    return !(loggerCompatible(set) && typeof set.reps === "number" &&
      Number(draft.reps) === set.reps &&
      (draft.load === "" || draft.load == null ? null : Number(draft.load)) === (set.load?.value ?? null) &&
      (draft.RIR === "" || draft.RIR == null ? null : Number(draft.RIR)) === (set.rir ?? null));
  }));
  return (
    <>
    {error ? <p className="notice is-error" role="alert">{error}</p> : null}
    {storageError ? <p className="notice is-error" role="alert">{storageError}</p> : null}
    {session.sets.filter((set) => !loggerCompatible(set)).map((set) => (
      <div className="notice" key={set.set_id}>
        <p>Der Satzlogger benötigt Übungsnamen und Lasten in kg: {set.recorded_name || "Übung ohne Namen"}.</p>
        <button type="button" className="text-button" onClick={onOpenDetails}>Satzdetails öffnen</button>
      </div>
    ))}
    {past.date !== date ? <p className="quiet">Frühere Leistungen werden geladen …</p> : null}
    {past.warning ? <p className="notice" role="status">{past.warning}</p> : null}
    {plannedSession ? <details>
      <summary>Aktuellen Plan für diese Einheit ansehen</summary>
      <p className="quiet">Nur eindeutig zugeordnete Vorgaben erscheinen als Vorschläge im Satzlogger.</p>
      <SessionSummary session={plannedSession} planned />
    </details> : null}
    <SetLogger gym={gym} date={date} history={past.entries} requireExplicitValues v2Suggestions continuous
      busy={busy || past.date !== date} draftEditableWhileBusy={draftEditableWhileBusy && past.date === date}
      saveError={saveError || error} draftWarning={storageError || draftWarning} initialDrafts={initialDrafts}
      onDraftsChange={(drafts) => {
        const hasDrafts = Object.keys(drafts).length > 0;
        const warning = writeSessionDraft(draftOwner, date, session.session_id,
          hasDrafts ? { revision: getRevision(), drafts } : null);
        setStorageError(warning);
        if (!warning) onDraftWritten?.(hasDrafts);
      }}
      onDraftChange={onDraftChange}
      historicalLoadCompatible={(set, recent) => typeof set.load_convention === "string" &&
        set.load_convention.length > 0 && set.load_convention === recent?.load_convention &&
        (set.load_label ?? null) === (recent?.load_label ?? null)}
      currentLoadCompatible={() => true}
      getJson={getJson} postJson={postJson} putJson={putJson}
      restSince={restSince} restSeconds={restSeconds} restAnnouncements={restAnnouncements}
      onRestStart={onRestStart} onRestExtend={onRestExtend} onRestCancel={onRestCancel}
      onActiveSetChange={onActiveSetChange} onClose={onSave} onSetSaved={onSave}
      onNestedChange={(_path, _sets, operation) => {
        if (operation?.op !== "insert") return false;
        const id = onNewId();
        if (!id) return false;
        undo.current = [];
        const source = operation.set;
        if (onUpdate((sets) => {
          const anchor = operation.sourceSetId ? compatible[operation.index - 1]?.set_id : null;
          const anchorIndex = anchor ? sets.findIndex((set) => set.set_id === anchor) : -1;
          if (operation.sourceSetId && (!anchor || anchorIndex < 0)) return false;
          const at = anchor ? anchorIndex + 1 : sets.length;
          sets.splice(at, 0, {
            set_id: id, recorded_name: source.exercise,
            ...(source.exercise_id != null ? { exercise_id: source.exercise_id } : {}),
            ...(source.variant_id != null ? { variant_id: source.variant_id } : {}),
            ...(source.personal_exercise_id != null ? { personal_exercise_id: source.personal_exercise_id } : {}),
          });
        }) === false) {
          setError("Der Satz konnte gerade nicht hinzugefügt werden.");
          return false;
        }
        return id;
      }}
      onActualsChange={(_section, _field, changes, index, metadata) => {
        const id = compatible[index]?.set_id;
        const current = session.sets.find((set) => set.set_id === id);
        if (!current) return false;
        if (metadata?.action === "undo") {
          const previous = undo.current.at(-1);
          if (!previous || !current || current.set_id !== previous.after.set_id ||
              ["reps", "load", "rir"].some((key) =>
                JSON.stringify(current[key]) !== JSON.stringify(previous.after[key]))) {
            setError("Der Satz wurde inzwischen geändert. Rückgängig ist nicht möglich; prüfe die Satzdetails.");
            return false;
          }
          if (onUpdate((sets) => {
            const target = sets.find((set) => set.set_id === id);
            if (!target) return false;
            for (const key of ["reps", "load", "rir"]) {
              if (Object.hasOwn(previous.before, key)) target[key] = structuredClone(previous.before[key]);
              else delete target[key];
            }
          }) === false) {
            setError("Der Satz konnte gerade nicht zurückgenommen werden.");
            return false;
          }
          undo.current.pop();
          setError("");
          return true;
        }
        const before = structuredClone(current);
        const after = structuredClone(current);
        if (Object.hasOwn(changes, "reps")) after.reps = changes.reps === "" ? null : changes.reps;
        if (Object.hasOwn(changes, "load")) {
          if (changes.load !== "") after.load = { ...after.load, value: changes.load, unit: "kg" };
          else if (after.load != null) after.load = { ...after.load, value: null };
        }
        if (Object.hasOwn(changes, "RIR")) after.rir = changes.RIR === "" ? null : changes.RIR;
        if (onUpdate((sets) => {
          const originalIndex = sets.findIndex((set) => set.set_id === id);
          if (originalIndex < 0) return false;
          sets[originalIndex] = after;
        }) === false) {
          setError("Der Satz konnte gerade nicht geändert werden.");
          return false;
        }
        undo.current.push({ before, after });
        setError("");
        return true;
      }}
    />
    </>
  );
}

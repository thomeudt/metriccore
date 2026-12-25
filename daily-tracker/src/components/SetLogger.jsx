// Saetze einzeln protokollieren: grosse Tasten, Werte vom letzten Mal als Vorschlag
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import RestTimer from "./RestTimer.jsx";
import Stepper from "./Stepper.jsx";
import { fmtShortDate, toNumber } from "../helpers/format.js";
import { describeSets, isSetDone, lastSetsFor } from "../helpers/sessions.js";
import { findExercise } from "../movement/exerciseIndex.js";
import { closeHistoryOverlay, openHistoryOverlay } from "../hooks/useViewHistory.js";
import MovementDialog from "../movement/MovementDialog.jsx";

const MovementPreview = lazy(() => import("../movement/MovementPreview.jsx"));
const MOVEMENT_OVERLAY = "movement";

const RIR_OPTIONS = [0, 1, 2, 3, 4];

function firstNumber(text) {
  const m = String(text ?? "").replace(",", ".").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function activeMovement(set, index, startImmediately) {
  const approved = findExercise({ id: set.exercise_id, name: set.exercise }, false);
  return {
    mode: "active", id: approved?.id ?? null, name: set.exercise, tempo: set.tempo, setIndex: index, startImmediately,
    alreadyRecorded: isSetDone(set),
    prescription: { reps: set.planned_reps, load: set.planned_load, rir: set.RIR },
  };
}

export default function SetLogger({ gym, date, history, onNestedChange, onActualsChange, onSetSaved, onClose, restSince, onRestStart }) {
  const sets = gym.sets;
  const firstOpen = sets.findIndex((s) => !isSetDone(s));
  const [picked, setPicked] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [undoStack, setUndoStack] = useState([]);
  const [newExercise, setNewExercise] = useState("");
  const [movement, setMovement] = useState(null);
  const movementTrigger = useRef(null);
  const activeTrigger = useRef(null);
  const index = picked != null && picked < sets.length ? picked : Math.max(0, firstOpen);
  const set = sets[index];
  const navigationRef = useRef({ sets, index });

  useEffect(() => { navigationRef.current = { sets, index }; }, [sets, index]);
  useEffect(() => {
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) {
      const state = { ...window.history.state };
      delete state.overlay;
      delete state.overlayData;
      window.history.replaceState(state, "");
    }
    const onPopState = (event) => {
      const data = event.state?.overlayData;
      if (event.state?.overlay === MOVEMENT_OVERLAY && data?.mode === "active") {
        const current = navigationRef.current;
        const target = current.sets[data.setIndex];
        if (target && current.index === data.setIndex && !data.completed) {
          setMovement(activeMovement(target, data.setIndex, false));
        } else {
          window.history.back();
        }
      } else if (event.state?.overlay === MOVEMENT_OVERLAY && findExercise({ id: data?.id })) {
        setMovement({ mode: "preview", id: data.id, tempo: data.tempo });
      } else {
        setMovement(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);
  const closeMovement = useCallback(() => {
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) closeHistoryOverlay(MOVEMENT_OVERLAY);
    else setMovement(null);
  }, []);

  // Alles erledigt und kein Satz zum Aendern ausgewaehlt
  const isFinished = firstOpen < 0 && picked == null;

  // Aufeinanderfolgende Saetze derselben Uebung bilden eine Zeile
  const groups = useMemo(() => {
    const out = [];
    sets.forEach((s, i) => {
      const last = out[out.length - 1];
      if (last && last.exercise === s.exercise) last.idx.push(i);
      else out.push({ exercise: s.exercise, idx: [i] });
    });
    return out;
  }, [sets]);
  const group = groups.find((g) => g.idx.includes(index));
  const last = useMemo(() => (set ? lastSetsFor(history, set.exercise, date) : null), [history, set, date]);

  function suggestion() {
    if (isSetDone(set)) return { load: set.load, reps: set.reps, RIR: toNumber(set.RIR) };
    const position = group.idx.indexOf(index);
    const before = group.idx.slice(0, position).map((i) => sets[i]).filter(isSetDone).pop();
    const recent = last?.sets[position] || last?.sets.at(-1);
    // Reihenfolge: vorheriger Satz, dann Plan, dann letztes Mal
    return {
      load: toNumber(before?.load) ?? firstNumber(set.planned_load) ?? toNumber(recent?.load) ?? 0,
      reps: toNumber(before?.reps) ?? firstNumber(set.planned_reps) ?? toNumber(recent?.reps) ?? 10,
      RIR: toNumber(before?.RIR) ?? firstNumber(set.RIR) ?? toNumber(recent?.RIR),
    };
  }

  function addSet(exercise, at) {
    const copy = { exercise, planned_reps: "", planned_load: "", reps: "", load: "", RIR: "", tempo: "", notes: "" };
    onNestedChange(["gym", "sets"], [...sets.slice(0, at), copy, ...sets.slice(at)]);
    // Die Positionen dahinter verschieben sich
    setDrafts({});
    setUndoStack([]);
    setPicked(at);
  }

  function addExercise(e) {
    e.preventDefault();
    const name = newExercise.trim();
    if (!name) return;
    addSet(name, sets.length);
    setNewExercise("");
  }

  const knownExercises = useMemo(() => {
    const names = new Set();
    for (const entry of history || []) for (const s of entry?.data?.gym?.sets || []) if (s?.exercise) names.add(s.exercise);
    return [...names].sort((a, b) => a.localeCompare(b, "de"));
  }, [history]);

  const addForm = (
    <div className="add-exercise">
      <label htmlFor="new-exercise">Weitere Übung</label>
      <div>
        <input id="new-exercise" type="text" list="known-exercises" value={newExercise}
          onChange={(e) => setNewExercise(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") addExercise(e); }} />
        <button type="button" className="secondary" onClick={addExercise} disabled={!newExercise.trim()}>Hinzufügen</button>
      </div>
      <datalist id="known-exercises">{knownExercises.map((n) => <option key={n} value={n} />)}</datalist>
    </div>
  );

  if (!set) return <div className="logger"><p className="quiet">Für diesen Tag sind keine Übungen geplant. Füge die erste hinzu.</p>{addForm}</div>;

  const draft = { ...suggestion(), ...drafts[index] };
  const change = (patch) => setDrafts((d) => ({ ...d, [index]: { ...d[index], ...patch } }));
  const canSave = Number(draft.reps) > 0 && toNumber(draft.load) !== null;
  const doneCount = sets.filter(isSetDone).length;
  const loadStep = Number(draft.load) < 20 ? 0.5 : 2.5;
  const plan = [set.planned_reps && `${set.planned_reps} Wdh.`, set.planned_load && set.planned_load !== "N/A" && set.planned_load].filter(Boolean).join(", ");
  const exercise = findExercise({ id: set.exercise_id, name: set.exercise });

  function saveSet() {
    onActualsChange("gym", "sets", { reps: draft.reps, load: draft.load, RIR: draft.RIR ?? "" }, index);
    if (!gym.done) onNestedChange(["gym", "done"], true);
    onSetSaved?.();
    onRestStart?.();
    setUndoStack((u) => [...u, { index, before: { reps: set.reps, load: set.load, RIR: set.RIR } }]);
    setDrafts((d) => ({ ...d, [index]: undefined }));
    // Weiter zum naechsten offenen Satz, zuerst innerhalb der Uebung
    const open = (i) => i !== index && !isSetDone(sets[i]);
    const rest = sets.map((_, i) => i).filter(open);
    setPicked(group.idx.find(open) ?? rest.find((i) => i > index) ?? rest[0] ?? null);
  }

  function startActiveSet() {
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) return;
    openHistoryOverlay(MOVEMENT_OVERLAY, { mode: "active", setIndex: index });
    setMovement(activeMovement(set, index, true));
  }

  function completeActiveSet() {
    if (movement?.mode !== "active" || movement.setIndex !== index || !canSave) return;
    const state = window.history.state;
    if (state?.overlayData?.completed) return;
    if (state?.overlay === MOVEMENT_OVERLAY && state.overlayData?.mode === "active") {
      window.history.replaceState({ ...state, overlayData: { ...state.overlayData, completed: true } }, "");
    }
    closeMovement();
    saveSet();
  }

  function undo() {
    const step = undoStack.at(-1);
    if (!step) return;
    onActualsChange("gym", "sets", step.before, step.index);
    onSetSaved?.();
    setUndoStack((u) => u.slice(0, -1));
    setPicked(step.index);
  }

  return (
    <div className="logger">
      <div className="logger-progress">
        <div aria-hidden="true">{sets.map((s, i) => <i key={i} className={isSetDone(s) ? "is-done" : ""} />)}</div>
        <p><span>{doneCount} von {sets.length} Sätzen</span>{restSince && !isFinished ? <RestTimer key={restSince} since={restSince} /> : null}</p>
      </div>

      {isFinished ? (
        <div className="logger-current">
          <h3>Alle Sätze fertig</h3>
          <p className="quiet">Trag unten noch RPE und Beschwerden ein oder schließe die Einheit ab.</p>
        </div>
      ) : (
        <div className="logger-current">
          <div className="logger-heading">
            <div>
              <h3>{set.exercise}</h3>
              {exercise?.review.status === "draft" && <span className="movement-draft">Entwurf</span>}
            </div>
            {exercise && (
              <button ref={movementTrigger} type="button" className="movement-preview" aria-label={`Bewegung für ${set.exercise} ansehen`}
                onClick={() => {
                  if (window.history.state?.overlay === MOVEMENT_OVERLAY) return;
                  const data = { mode: "preview", id: exercise.id, tempo: set.tempo };
                  openHistoryOverlay(MOVEMENT_OVERLAY, data);
                  setMovement(data);
                }}>
                <Suspense fallback={null}><MovementPreview id={exercise.id} /></Suspense>
              </button>
            )}
          </div>
          <p className="quiet">
            Satz {group.idx.indexOf(index) + 1} von {group.idx.length}{isSetDone(set) ? ", erledigt" : ""}{plan ? `, Plan ${plan}` : ""}
            {last ? <><br />{fmtShortDate(last.date)} {describeSets(last.sets)}</> : null}
          </p>
          <button ref={activeTrigger} type="button" className="secondary active-start" onClick={startActiveSet}>Satz beginnen</button>
          <Stepper label="Gewicht" unit="Kilogramm" value={draft.load} step={loadStep} inputStep="any" onChange={(load) => change({ load })} />
          <Stepper label="Wiederholungen" unit="Wiederholungen" value={draft.reps} step={1} onChange={(reps) => change({ reps })} />
          <div className="field" role="group" aria-label="Wiederholungen in Reserve">
            <span>Wiederholungen in Reserve</span>
            <div className="segmented">
              {RIR_OPTIONS.map((n) => (
                <button key={n} type="button" aria-pressed={draft.RIR != null && (n === 4 ? draft.RIR >= 4 : Math.floor(draft.RIR) === n)} onClick={() => change({ RIR: n })}>{n === 4 ? "4+" : n}</button>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="action-bar">
        <button type="button" className="undo-button" aria-label="Letzten Satz zurücknehmen" onClick={undo} disabled={!undoStack.length}>
          <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M8 3L3 8l5 5M3 8h10a5 5 0 010 10H8" /></svg>
        </button>
        {isFinished
          ? <button type="button" className="gym-action" onClick={onClose}>Einheit abschließen</button>
          : <button type="button" className="gym-action" onClick={saveSet} disabled={!canSave}>{isSetDone(set) ? "Satz ändern" : "Satz fertig"}</button>}
      </div>

      <ul className="logger-list">
        {groups.map((g) => (
          <li key={g.idx[0]}>
            <button type="button" aria-pressed={!isFinished && g === group} onClick={() => setPicked(g.idx.find((i) => !isSetDone(sets[i])) ?? g.idx[0])}>
              <span>{g.exercise}</span>
              <span className="marks" role="img" aria-label={`${g.idx.filter((i) => isSetDone(sets[i])).length} von ${g.idx.length} Sätzen`}>
                {g.idx.map((i) => <i key={i} className={isSetDone(sets[i]) ? "is-done" : ""} />)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="text-button" onClick={() => addSet(set.exercise, group.idx.at(-1) + 1)}>Satz für {set.exercise} hinzufügen</button>
      {addForm}
      {movement && <MovementDialog mode={movement.mode} id={movement.id}
        name={movement.name ?? findExercise({ id: movement.id })?.name} tempo={movement.tempo}
        prescription={movement.prescription} startImmediately={movement.startImmediately} alreadyRecorded={movement.alreadyRecorded}
        canComplete={movement.mode === "active" && movement.setIndex === index && canSave}
        onComplete={completeActiveSet} onClose={closeMovement}
        returnFocusRef={movement.mode === "active" ? activeTrigger : movementTrigger} />}
    </div>
  );
}

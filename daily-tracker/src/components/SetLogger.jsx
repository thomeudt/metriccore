// Saetze einzeln protokollieren: grosse Tasten, Werte vom letzten Mal als Vorschlag
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import RestTimer from "./RestTimer.jsx";
import SetInputFields from "./SetInputFields.jsx";
import { fmtShortDate, toNumber } from "../helpers/format.js";
import { describeSets, isSetDone, lastSetsFor, sameExercise } from "../helpers/sessions.js";
import { findExercise } from "../movement/exerciseIndex.js";
import { movementFor } from "../movement/movementFor.js";
import { closeHistoryOverlay, openHistoryOverlay } from "../hooks/useViewHistory.js";
import MovementDialog from "../movement/MovementDialog.jsx";
import ExercisePicker from "./ExercisePicker.jsx";
import { playVoice, stopVoice, unlockVoice } from "../audio/voice.js";

const MovementPreview = lazy(() => import("../movement/MovementPreview.jsx"));
const MOVEMENT_OVERLAY = "movement";

function firstNumber(text) {
  const m = String(text ?? "").replace(",", ".").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function activeMovement(set, index, startImmediately, catalog, setDone) {
  const approved = movementFor(set, catalog, false);
  const matched = approved ?? movementFor(set, catalog, true);
  return {
    mode: "active", id: approved?.id ?? (matched?.guidedTempo === false ? matched.id : null),
    name: set.exercise, tempo: set.tempo, setIndex: index, startImmediately,
    alreadyRecorded: setDone(set),
prescription: { reps: set.planned_reps, load: set.planned_load, rir: setDone(set) ? set.RIR : set.planned_rir ?? set.RIR,
      rest: set.rest_seconds == null ? null : `${set.rest_seconds} s` }
  };
}

export default function SetLogger({ gym, date, history, onNestedChange, onActualsChange, onSetSaved, onClose, restSince, restSeconds, restAnnouncements = false, onRestStart, onRestExtend, onRestCancel, onActiveSetChange, getJson, postJson, putJson, onDraftChange, requireExplicitValues = false, v2Suggestions = false, continuous = false, busy = false, draftEditableWhileBusy = false, saveError = "", draftWarning = "", initialDrafts = {}, onDraftsChange, historicalLoadCompatible = () => true, currentLoadCompatible = historicalLoadCompatible }) {
  const sets = gym.sets;
  const setDone = useCallback((set) => isSetDone(set, requireExplicitValues), [requireExplicitValues]);
  const firstOpen = sets.findIndex((s) => !setDone(s));
  const [picked, setPickedState] = useState(null);
  const [drafts, setDrafts] = useState(initialDrafts);
  const draftsRef = useRef(initialDrafts);
  const savingRef = useRef(false);
  const [savePending, setSavePending] = useState(false);
  const pendingUndoRef = useRef(null);
  const [undoPending, setUndoPending] = useState(false);
  const [localError, setLocalError] = useState("");
  const [pickerDirty, setPickerDirty] = useState(false);
  const [undoStack, setUndoStack] = useState([]);
  const [catalog, setCatalog] = useState(null);
  const [movement, setMovement] = useState(null);
  const movementTrigger = useRef(null);
  const activeTrigger = useRef(null);
  const completingRef = useRef(false);
  const pickedIndex = picked == null ? -1 : picked.id != null
    ? sets.findIndex((item) => item.set_id === picked.id) : picked.index;
  const index = pickedIndex >= 0 && pickedIndex < sets.length ? pickedIndex : Math.max(0, firstOpen);
  const setPicked = (next) => setPickedState(next == null ? null : { index: next, id: sets[next]?.set_id ?? null });
  const set = sets[index];
  const navigationRef = useRef({ sets, index, catalog });
  const draftChangeRef = useRef(onDraftChange);
  const draftKey = (item, itemIndex) => item?.set_id ?? itemIndex;
  const activeSetOpen = movement?.mode === "active";

  function updateDrafts(next) {
    draftsRef.current = next;
    setDrafts(next);
    onDraftsChange?.(next);
  }

  useEffect(() => { navigationRef.current = { sets, index, catalog }; }, [sets, index, catalog]);
  useEffect(() => { draftChangeRef.current = onDraftChange; }, [onDraftChange]);
  useEffect(() => {
    onActiveSetChange?.(activeSetOpen);
    return () => onActiveSetChange?.(false);
  }, [activeSetOpen, onActiveSetChange]);
  useEffect(() => {
    draftChangeRef.current?.(pickerDirty || Object.values(drafts).some((draft) => draft && Object.keys(draft).length));
  }, [drafts, pickerDirty]);
  useEffect(() => () => { draftChangeRef.current?.(false); }, []);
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
          setMovement(activeMovement(target, data.setIndex, false, current.catalog, setDone));
        } else {
          window.history.back();
        }
      } else if (event.state?.overlay === MOVEMENT_OVERLAY && continuous && data?.mode === "rest" &&
                 navigationRef.current.sets[data.nextIndex]) {
        setPickedState({ index: data.nextIndex, id: navigationRef.current.sets[data.nextIndex]?.set_id ?? null });
        setMovement(data);
      } else if (event.state?.overlay === MOVEMENT_OVERLAY && continuous && data?.mode === "finished" &&
                 navigationRef.current.sets.every(setDone)) {
        setMovement(data);
      } else if (event.state?.overlay === MOVEMENT_OVERLAY && findExercise({ id: data?.id })) {
        setMovement({ mode: "preview", id: data.id, tempo: data.tempo });
      } else {
        if (!completingRef.current) stopVoice();
        completingRef.current = false;
        setMovement(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [continuous, setDone]);
  const closeMovement = useCallback(() => {
    stopVoice();
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) closeHistoryOverlay(MOVEMENT_OVERLAY);
    else setMovement(null);
  }, []);
  const closeCompletedMovement = useCallback(() => {
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) {
      completingRef.current = true;
      closeHistoryOverlay(MOVEMENT_OVERLAY);
    } else setMovement(null);
  }, []);

  // Alles erledigt und kein Satz zum Aendern ausgewaehlt
  const isFinished = firstOpen < 0 && pickedIndex < 0;

  // Aufeinanderfolgende Saetze derselben Uebung bilden eine Zeile
  const groups = useMemo(() => {
    const out = [];
    sets.forEach((s, i) => {
      const last = out[out.length - 1];
      if (last && last.exercise === s.exercise && sameExercise(sets[last.idx[0]], s)) last.idx.push(i);
      else out.push({ exercise: s.exercise, idx: [i] });
    });
    return out;
  }, [sets]);
  const group = groups.find((g) => g.idx.includes(index));
  const last = useMemo(() => (set ? lastSetsFor(history, set.exercise, date, set) : null), [history, set, date]);

  function suggestion(targetIndex) {
    const target = sets[targetIndex];
    if (setDone(target)) return { load: target.load, reps: target.reps, RIR: toNumber(target.RIR) };
    const targetGroup = groups.find((item) => item.idx.includes(targetIndex));
    const position = targetGroup.idx.indexOf(targetIndex);
    const previous = v2Suggestions
      ? sets.slice(0, targetIndex).filter((item) => sameExercise(target, item))
      : targetGroup.idx.slice(0, position).map((i) => sets[i]);
    const before = previous.filter(setDone).pop();
    const priorHistory = targetIndex === index ? last : lastSetsFor(history, target.exercise, date, target);
    const recent = priorHistory?.sets[position] || priorHistory?.sets.at(-1);
    // Reihenfolge: vorheriger Satz, dann Plan, dann letztes Mal
    return {
      load: (currentLoadCompatible(target, before) ? toNumber(before?.load) : null) ?? firstNumber(target.planned_load) ??
        (historicalLoadCompatible(target, recent) ? toNumber(recent?.load) : null) ?? (requireExplicitValues ? "" : 0),
      reps: (v2Suggestions ? firstNumber(target.planned_reps) : null) ?? toNumber(before?.reps) ??
        firstNumber(target.planned_reps) ?? toNumber(recent?.reps) ?? (requireExplicitValues ? "" : 10),
      RIR: (v2Suggestions ? firstNumber(target.planned_rir) : null) ?? toNumber(before?.RIR) ??
        firstNumber(target.planned_rir) ?? firstNumber(target.RIR) ?? toNumber(recent?.RIR),
    };
  }

  function addSet(source, at) {
    if (busy || savingRef.current || pendingUndoRef.current) return false;
    if (Object.values(drafts).some((draft) => draft && Object.keys(draft).length) &&
        !window.confirm("Die aktuellen Satz-Eingaben verwerfen und einen weiteren Satz hinzufügen?")) return false;
    const copy = { exercise: source.exercise, planned_reps: "", planned_load: "", reps: "", load: "", RIR: "", tempo: "", notes: "" };
    for (const key of ["exercise_id", "variant_id", "personal_exercise_id"]) {
      if (source[key] != null) copy[key] = source[key];
    }
    const inserted = onNestedChange(["gym", "sets"], [...sets.slice(0, at), copy, ...sets.slice(at)],
      { op: "insert", index: at, set: copy, sourceSetId: source.set_id ?? null });
    if (inserted === false) return false;
    // Die Positionen dahinter verschieben sich
    updateDrafts({});
    setUndoStack([]);
    setPickedState({ index: at, id: typeof inserted === "string" ? inserted : null });
    return true;
  }

  const addForm = <ExercisePicker history={history} getJson={getJson} postJson={postJson} putJson={putJson}
    onDraftChange={setPickerDirty} disabled={busy || savePending || undoPending}
    onAdd={(exercise) => addSet(exercise, sets.length)} onCatalog={setCatalog} />;

  if (!set) return <div className="logger"><p className="quiet">Für diesen Tag sind keine Übungen geplant. Füge die erste hinzu.</p>{addForm}</div>;

  const key = draftKey(set, index);
  const draft = { ...suggestion(index), ...drafts[key] };
  const change = (patch) => updateDrafts({ ...draftsRef.current, [key]: { ...draftsRef.current[key], ...patch } });
  const canSave = !busy && !undoPending && Number(draft.reps) > 0 &&
    ((requireExplicitValues && (draft.load === "" || draft.load == null)) || toNumber(draft.load) !== null);
  const doneCount = sets.filter(setDone).length;
  const plan = [set.planned_reps && `${set.planned_reps} Wdh.`, set.planned_load && set.planned_load !== "N/A" && set.planned_load].filter(Boolean).join(", ");
  const exercise = movementFor(set, catalog);

  function confirmSave() {
    try {
      return Promise.resolve(onSetSaved?.());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function saveSet(scheduledAt) {
    if (!canSave || savingRef.current) return null;
    unlockVoice();
    const alreadyDone = setDone(set);
    if (continuous) updateDrafts({ ...draftsRef.current, [key]: { ...draft } });
    if (onActualsChange("gym", "sets", { reps: draft.reps, load: draft.load, RIR: draft.RIR ?? "" }, index) === false) return null;
    if (!gym.done) onNestedChange(["gym", "done"], true);
    let confirmation;
    if (continuous) {
      savingRef.current = true;
      setSavePending(true);
      setLocalError("");
      confirmation = confirmSave().then((confirmed) => {
        if (confirmed === true) {
          const nextDrafts = { ...draftsRef.current };
          delete nextDrafts[key];
          updateDrafts(nextDrafts);
          return true;
        }
        onRestCancel?.();
        setLocalError("Der Satz wurde nicht bestätigt. Prüfe den Speicherstand.");
        return false;
      }).catch((error) => {
        console.warn("Satz konnte nicht bestätigt werden:", error);
        onRestCancel?.();
        setLocalError("Satz konnte nicht gespeichert werden. Die Eingaben bleiben als Entwurf erhalten.");
        return false;
      }).finally(() => { savingRef.current = false; setSavePending(false); });
    } else {
      onSetSaved?.();
      const nextDrafts = { ...draftsRef.current };
      delete nextDrafts[key];
      updateDrafts(nextDrafts);
    }
    setUndoStack((u) => [...u, { index, key, draft: { ...draft }, before: { reps: set.reps, load: set.load, RIR: set.RIR } }]);
    // Weiter zum naechsten offenen Satz, zuerst innerhalb der Uebung
    const open = (i) => i !== index && !setDone(sets[i]);
    const rest = sets.map((_, i) => i).filter(open);
    onRestStart?.(set.rest_seconds, { announce: !alreadyDone && rest.length > 0 });
    if (!alreadyDone && !continuous && rest.length) void playVoice("set-complete");
    if (!alreadyDone && continuous && rest.length) {
      void confirmation.then((confirmed) => {
        const state = window.history.state;
        if (confirmed && state?.overlay === MOVEMENT_OVERLAY && state.overlayData?.mode === "rest" &&
            state.overlayData.finishedIndex === index) void playVoice("set-complete", scheduledAt);
      });
    }
    const nextIndex = group.idx.find(open) ?? rest.find((i) => i > index) ?? rest[0] ?? null;
    setPicked(continuous && nextIndex == null ? index : nextIndex);
    return { nextIndex, confirmation, announceWorkout: !alreadyDone };
  }

  function startActiveSet() {
    if (window.history.state?.overlay === MOVEMENT_OVERLAY) return;
    onRestCancel?.();
    unlockVoice();
    void playVoice("ready");
    openHistoryOverlay(MOVEMENT_OVERLAY, { mode: "active", setIndex: index });
    setMovement(activeMovement(set, index, true, catalog, setDone));
  }

  const completeActiveSet = (now, scheduledAt) => {
    if (movement?.mode !== "active" || movement.setIndex !== index || !canSave) return;
    const state = window.history.state;
    if (state?.overlayData?.completed) return;
    if (!continuous) {
      if (state?.overlay === MOVEMENT_OVERLAY && state.overlayData?.mode === "active") {
        window.history.replaceState({ ...state, overlayData: { ...state.overlayData, completed: true } }, "");
      }
      completingRef.current = true;
      closeMovement();
      saveSet();
      return;
    }
    const result = saveSet(scheduledAt);
    if (!result) return;
    if (result.nextIndex == null) {
      finishAfterConfirmation(result);
    } else updateMovement(completedMovement(result, now));
  };

  function completedMovement(result, now) {
    return result.nextIndex == null ? { mode: "finished" } : {
      mode: "rest", nextIndex: result.nextIndex, finishedIndex: index,
      since: now, seconds: Number.isFinite(set.rest_seconds) ? set.rest_seconds : null,
    };
  }

  function completeFromLogger(now, scheduledAt) {
    const result = saveSet(scheduledAt);
    if (!result) return;
    const next = result.nextIndex == null ? activeMovement(set, index, false, catalog, setDone) : completedMovement(result, now);
    openHistoryOverlay(MOVEMENT_OVERLAY, next);
    setMovement(next);
    if (result.nextIndex == null) finishAfterConfirmation(result);
  }

  function finishAfterConfirmation(result) {
    void result.confirmation.then((confirmed) => {
      if (!confirmed) return;
      setPicked(null);
      const state = window.history.state;
      if (state?.overlay === MOVEMENT_OVERLAY && state.overlayData?.mode === "active" &&
          state.overlayData.setIndex === index) {
        if (result.announceWorkout) void playVoice("workout-complete");
        updateMovement({ mode: "finished" });
      }
    });
  }

  function undo() {
    const step = undoStack.at(-1);
    if (!step || busy || savingRef.current) return false;
    const stepIndex = typeof step.key === "string" ? sets.findIndex((item) => item.set_id === step.key) : step.index;
    if (stepIndex < 0) {
      setLocalError("Der Satz wurde geändert und kann nicht zurückgenommen werden.");
      return false;
    }
    if (!continuous) {
      if (onActualsChange("gym", "sets", step.before, stepIndex, { action: "undo" }) === false) return false;
      stopVoice();
      onRestCancel?.();
      onSetSaved?.();
      setUndoStack((u) => u.slice(0, -1));
      setPicked(stepIndex);
      return true;
    }
    if (!pendingUndoRef.current) {
      if (onActualsChange("gym", "sets", step.before, stepIndex, { action: "undo" }) === false) return false;
      updateDrafts({ ...draftsRef.current, [step.key]: step.draft });
      pendingUndoRef.current = step;
      setUndoPending(true);
    }
    stopVoice();
    onRestCancel?.();
    savingRef.current = true;
    setSavePending(true);
    setLocalError("");
    return confirmSave().then((confirmed) => {
      if (confirmed !== true) {
        setLocalError("Rückgängig wurde nicht bestätigt. Prüfe den Speicherstand.");
        return false;
      }
      pendingUndoRef.current = null;
      setUndoPending(false);
      setUndoStack((u) => u.slice(0, -1));
      setPicked(stepIndex);
      return true;
    }).catch((error) => {
      console.warn("Rückgängig konnte nicht bestätigt werden:", error);
      setLocalError("Rückgängig konnte nicht gespeichert werden. Die Eingaben bleiben erhalten.");
      return false;
    }).finally(() => { savingRef.current = false; setSavePending(false); });
  }

  function updateMovement(next) {
    const state = window.history.state;
    if (state?.overlay === MOVEMENT_OVERLAY) window.history.replaceState({ ...state, overlayData: next }, "");
    setMovement(next);
  }

  function startNextSet() {
    if (busy || saveError || savingRef.current || movement?.mode !== "rest") return;
    const target = sets[movement.nextIndex];
    if (!target || setDone(target)) return;
    onRestCancel?.();
    unlockVoice();
    void playVoice("ready");
    setPicked(movement.nextIndex);
    updateMovement(activeMovement(target, movement.nextIndex, true, catalog, setDone));
  }

  async function undoRest() {
    if (movement?.mode !== "rest") return;
    const previous = undoStack.at(-1);
    if (!previous || !await undo()) return;
    updateMovement({ ...activeMovement(sets[previous.index], previous.index, false, catalog, setDone),
      alreadyRecorded: setDone(previous.before) });
  }

  function extendRest(now) {
    if (movement?.mode !== "rest" || movement.seconds == null) return;
    const elapsed = Math.max(0, (now - movement.since) / 1000);
    const seconds = Math.max(movement.seconds, elapsed) + 30;
    onRestExtend?.({ since: movement.since, seconds });
    updateMovement({ ...movement, seconds });
  }

  const nextSet = movement?.mode === "rest" ? sets[movement.nextIndex] : null;
  const nextDraft = nextSet ? { ...suggestion(movement.nextIndex), ...drafts[draftKey(nextSet, movement.nextIndex)] } : null;
  const finishedGroup = movement?.mode === "rest" ? groups.find((item) => item.idx.includes(movement.finishedIndex)) : null;
  const nextGroup = movement?.mode === "rest" ? groups.find((item) => item.idx.includes(movement.nextIndex)) : null;
  const nextExercise = Boolean(finishedGroup && nextGroup && finishedGroup !== nextGroup);
  const nextMovement = nextExercise && nextSet ? movementFor(nextSet, catalog, false) : null;

  return (
    <div className="logger">
      <div className="logger-progress">
        <div className="logger-progress-groups" aria-label="Satzfortschritt">
          {groups.map((item, groupIndex) => {
            const completed = item.idx.filter((i) => setDone(sets[i])).length;
            const current = !isFinished && item === group;
            return <div key={item.idx[0]} className={`logger-progress-group${current ? " is-current" : ""}`}
              role="group" aria-label={`Übung ${groupIndex + 1} von ${groups.length}, ${item.exercise}, ${completed} von ${item.idx.length} Sätzen erledigt${current ? ", aktuelle Übung" : ""}`}>
              {item.idx.map((i) => <i key={i} aria-hidden="true" className={setDone(sets[i]) ? "is-done" : ""} />)}
            </div>;
          })}
        </div>
        <p><span>{doneCount} von {sets.length} Sätzen</span>{restSince && !isFinished ? <RestTimer key={restSince} since={restSince} plannedSeconds={restSeconds}
          announcementsEnabled={restAnnouncements && !busy && !savePending && !saveError && !localError &&
            !undoPending && firstOpen >= 0 && movement?.mode !== "active"} /> : null}</p>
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
              <p className="logger-exercise-position">Übung {groups.indexOf(group) + 1} von {groups.length}</p>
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
            Satz {group.idx.indexOf(index) + 1} von {group.idx.length}{setDone(set) ? ", erledigt" : ""}{plan ? `, Plan ${plan}` : ""}
            {last ? <><br />{fmtShortDate(last.date)} {describeSets(last.sets)}</> : null}
          </p>
          <button ref={activeTrigger} type="button" className="secondary active-start" onClick={startActiveSet}>Satz beginnen</button>
          <SetInputFields draft={draft} onChange={change} disabled={busy && !draftEditableWhileBusy} />
        </div>
      )}

      <ul className="logger-list">
        {groups.map((g) => (
          <li key={g.idx[0]}>
            <button type="button" className={`logger-exercise${g.idx.every((i) => setDone(sets[i])) ? " is-complete" : ""}`}
              aria-current={!isFinished && g === group ? "step" : undefined} aria-pressed={!isFinished && g === group}
              onClick={() => setPicked(g.idx.find((i) => !setDone(sets[i])) ?? g.idx[0])}>
              <span>{g.exercise}</span>
              <span className="marks" role="img" aria-label={`${g.idx.filter((i) => setDone(sets[i])).length} von ${g.idx.length} Sätzen`}>
                {g.idx.map((i) => <i key={i} className={setDone(sets[i]) ? "is-done" : ""} />)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="text-button" disabled={busy || savePending || undoPending}
        onClick={() => addSet(set, group.idx.at(-1) + 1)}>Satz für {set.exercise} hinzufügen</button>
      {addForm}
      <div className="action-bar">
        <button type="button" className="undo-button" aria-label="Letzten Satz zurücknehmen" onClick={undo} disabled={!undoStack.length || busy}>
          <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M8 3L3 8l5 5M3 8h10a5 5 0 010 10H8" /></svg>
        </button>
        {isFinished
          ? <button type="button" className="gym-action" onClick={onClose}>Einheit abschließen</button>
          : <button type="button" className="gym-action" onClick={() => continuous ? completeFromLogger(Date.now(), performance.now()) : saveSet()} disabled={!canSave}>{setDone(set) ? "Satz ändern" : "Satz fertig"}</button>}
      </div>
      {movement && <MovementDialog mode={movement.mode} id={movement.id}
        name={movement.name ?? findExercise({ id: movement.id })?.name} tempo={movement.tempo}
        prescription={movement.prescription} startImmediately={movement.startImmediately} alreadyRecorded={movement.alreadyRecorded}
        draft={continuous && movement.mode === "active" ? draft : null} onDraftChange={change}
        rest={movement.mode === "rest" ? movement : null}
        next={nextSet ? { name: nextSet.exercise, ...nextDraft, isNewExercise: nextExercise, imageId: nextMovement?.id } : null}
        busy={busy} saveError={saveError || localError} draftWarning={draftWarning}
        onExtend={() => extendRest(Date.now())} onNext={startNextSet} onUndo={undoRest}
        canComplete={movement.mode === "active" && movement.setIndex === index && canSave}
        onComplete={() => completeActiveSet(Date.now(), performance.now())} onClose={closeMovement} onFinish={closeCompletedMovement}
        returnFocusRef={movement.mode === "active" ? activeTrigger : movementTrigger} />}
    </div>
  );
}

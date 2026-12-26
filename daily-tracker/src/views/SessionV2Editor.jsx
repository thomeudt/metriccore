import React, { useCallback, useEffect, useRef, useState } from "react";
import SessionWorkoutLink from "../components/SessionWorkoutLink.jsx";
import SessionWorkoutSync from "../components/SessionWorkoutSync.jsx";
import ExercisePicker from "../components/ExercisePicker.jsx";
import RestTimer from "../components/RestTimer.jsx";
import SessionDayFields from "../components/SessionDayFields.jsx";
import SessionSetLogger from "../components/SessionSetLogger.jsx";
import SessionRideSection from "../components/SessionRideSection.jsx";
import EntryFormShell from "../components/EntryFormShell.jsx";
import GymFeedbackFields from "../components/GymFeedbackFields.jsx";
import { invalidSessionDayField } from "../helpers/sessionDayFields.js";
import { getTrainingDashboard } from "../helpers/trainingDashboard.js";
import { closeHistoryOverlay, openHistoryOverlay } from "../hooks/useViewHistory.js";
import { findExercise } from "../movement/exerciseIndex.js";
import { movementFor } from "../movement/movementFor.js";
import MovementDialog from "../movement/MovementDialog.jsx";
import { discardDayDrafts, listDayDraftKeys, readSessionDraft, writeSessionDraft } from "../helpers/sessionDraftStorage.js";
import { sessionPlanSuggestions } from "../helpers/sessionPlanSuggestions.js";
import TempoHint from "../components/TempoHint.jsx";
import { unreadableTempo } from "../movement/tempo.js";
import { sportLabel, sportTab } from "../helpers/sessionSport.js";
import { fmtDayMonth, fmtWeekdayShort } from "../helpers/format.js";
import { loggerCompatible } from "../helpers/sessionLoggerHistory.js";

const kinds = ["plans", "actuals"];
const movementOverlay = "session-v2-movement";
const version = { plans: "DAY_PLAN v2", actuals: "DAILY_ACTUALS v2" };
const label = { plans: "Plan", actuals: "Erfasst" };
const setTypes = [["", "–"], ["warm-up", "Aufwärmen"], ["working", "Arbeitssatz"],
  ["top", "Top-Satz"], ["backoff", "Backoff"], ["drop", "Drop"], ["rest-pause", "Rest-Pause"]];
const emptyDay = (kind, date) => kind === "plans"
  ? { version: version.plans, date, status: "planned", sessions: [] }
  : { version: version.actuals, date, sessions: [] };
const isDirty = (item) => item?.day && JSON.stringify(item.day) !== item.baseline;
const numberOrNull = (value) => value === "" ? null : Number(value);
function LoadInput({ value, label, onChange }) {
  const [text, setText] = useState(value == null ? "" : String(value).replace(".", ","));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value == null ? "" : String(value).replace(".", ","));
  }, [value]);
  return <input type="text" inputMode="decimal" aria-label={label} value={text}
    onFocus={() => { focused.current = true; }}
    onBlur={() => {
      focused.current = false;
      setText(value == null ? "" : String(value).replace(".", ","));
    }}
    onChange={(event) => {
      const next = event.target.value;
      if (!/^\d*([.,]\d*)?$/.test(next)) return;
      setText(next);
      if (next === "") onChange(null);
      else if (/\d/.test(next)) onChange(Number(next.replace(",", ".")));
    }} />;
}
function SetDetails({ initialOpen, register, className, children }) {
  const [open, setOpen] = useState(initialOpen);
  return <details className={className} ref={register} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    {children}
  </details>;
}
function recordedVolume(session) {
  if (session.sets.some((set) => typeof set.reps !== "number" || !Number.isFinite(set.reps) || set.reps < 0)) return null;
  const sets = session.sets.filter((set) => typeof set.reps === "number" && set.reps > 0);
  if (!sets.length || sets.some((set) => typeof set.load?.value !== "number" ||
      !Number.isFinite(set.load.value) || set.load.value < 0 ||
      typeof set.load.unit !== "string" || set.load.unit.toLowerCase() !== "kg" ||
      typeof set.load.convention !== "string" || !set.load.convention ||
      set.load.convention !== sets[0].load.convention || (set.load.label ?? null) !== (sets[0].load.label ?? null))) return null;
  const total = sets.reduce((sum, set) => sum + set.reps * set.load.value, 0);
  return Number.isFinite(total) ? total : null;
}
function sameJson(left, right) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}
const validMoveLink = (item) => item && typeof item.session_id === "string" &&
  typeof item.from === "string" && typeof item.to === "string" &&
  (item.workout_link === null || (item.workout_link && typeof item.workout_link.workout_id === "string")) &&
  (item.scheduled_event === null || (item.scheduled_event && typeof item.scheduled_event.date === "string" &&
    Number.isSafeInteger(item.scheduled_event.event_id))) &&
  Array.isArray(item.linked_actuals) && item.linked_actuals.every((entry) =>
    entry && typeof entry.date === "string" && typeof entry.session_id === "string");

function loaded(kind, date, result) {
  if (!Number.isSafeInteger(result?.revision) || result.revision < 0 ||
      (!!result.day !== (result.revision > 0)) ||
      (result.day && (result.day.version !== version[kind] || result.day.date !== date ||
        !Array.isArray(result.day.sessions) || result.day.sessions.some((session) =>
          !session || typeof session.session_id !== "string" || typeof session.sport !== "string" ||
          (kind === "plans" ? !Array.isArray(session.exercises) ||
            session.exercises.some((exercise) => !exercise || !Array.isArray(exercise.sets))
            : !Array.isArray(session.sets) || session.sets.some((set) => !set || typeof set.set_id !== "string")))))) {
    throw new Error("Ungültige Antwort vom Server.");
  }
  const day = result.day ?? emptyDay(kind, date);
  return { day, revision: result.revision, baseline: JSON.stringify(day) };
}

export default function SessionV2Editor({ date, draftOwner, getJson, putJson, postJson, onDirtyChange, onBusyChange, onClose,
  nutritionEstimateAvailable = false, entryMode = false, planOnly = false, focus = "morning", onFocusChange, initialSessionId = null,
  onOpenCheckin, onOpenEntry }) {
  const [days, setDays] = useState({});
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [draftWarning, setDraftWarning] = useState("");
  const [conflictingDraft, setConflictingDraft] = useState(null);
  const [destination, setDestination] = useState("");
  const [preview, setPreview] = useState(null);
  const [moveError, setMoveError] = useState("");
  const [planBlocked, setPlanBlocked] = useState(false);
  const [actualBlocked, setActualBlocked] = useState(false);
  const [loggingSession, setLoggingSession] = useState(initialSessionId);
  const [linkDraftCount, setLinkDraftCount] = useState(0);
  const [loggerDraftCount, setLoggerDraftCount] = useState(0);
  const [loggerGeneration, setLoggerGeneration] = useState(0);
  const [loggerResets, setLoggerResets] = useState({});
  const [linkGeneration, setLinkGeneration] = useState(0);
  const [picker, setPicker] = useState(null);
  const [pickerDraft, setPickerDraft] = useState(false);
  const [rest, setRest] = useState(null);
  const [activeSetOpen, setActiveSetOpen] = useState(false);
  const [movement, setMovement] = useState(null);
  const [movementError, setMovementError] = useState("");
  const [movementLoading, setMovementLoading] = useState(false);
  const [strategyCandidate, setStrategyCandidate] = useState(null);
  const [estimateCandidate, setEstimateCandidate] = useState(null);
  const [estimateError, setEstimateError] = useState("");
  const [editingSport, setEditingSport] = useState(null);
  const [selectedSessionId, setSelectedSessionId] = useState(initialSessionId);
  const movementTrigger = useRef(null);
  const movementPending = useRef(false);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  const savingKindRef = useRef(null);
  const savingFromLoggerRef = useRef(false);
  const draftsWrittenDuringSave = useRef(new Set());
  const setDetailsRefs = useRef(new Map());
  const loggerRefs = useRef(new Map());
  const daysRef = useRef({});
  const linkDrafts = useRef(new Set());
  const loggerDrafts = useRef(new Set());
  const pickerDraftRef = useRef(false);
  const saveRef = useRef(null);
  const dateRef = useRef(date);
  dateRef.current = date;

  useEffect(() => {
    activeRef.current = true;
    if (window.history.state?.overlay === movementOverlay) {
      const state = { ...window.history.state };
      delete state.overlay;
      delete state.overlayData;
      window.history.replaceState(state, "");
    }
    const onPopState = (event) => {
      const data = event.state?.overlayData;
      setMovement(event.state?.overlay === movementOverlay && findExercise({ id: data?.id }) ? data : null);
    };
    window.addEventListener("popstate", onPopState);
    return () => { activeRef.current = false; window.removeEventListener("popstate", onPopState); };
  }, []);

  const closeMovement = useCallback(() => {
    if (window.history.state?.overlay === movementOverlay) closeHistoryOverlay(movementOverlay);
    else setMovement(null);
  }, []);

  async function openMovement(entry, trigger) {
    if (movementPending.current || window.history.state?.overlay === movementOverlay) return;
    movementPending.current = true;
    movementTrigger.current = trigger;
    setMovementLoading(true);
    setMovementError("");
    try {
      const registry = await getJson("/exercises");
      if (!Array.isArray(registry?.catalog?.exercises)) throw new Error("Ungültige Übungsbibliothek.");
      const match = movementFor(entry, registry.catalog);
      if (!match) throw new Error("Für diese Übung ist keine passende Bewegungsansicht verfügbar.");
      if (!activeRef.current || dateRef.current !== date) return;
      const data = { id: match.id, tempo: entry.tempo };
      openHistoryOverlay(movementOverlay, data);
      setMovement(data);
    } catch (error) {
      if (activeRef.current && dateRef.current === date) setMovementError(`Bewegung nicht verfügbar: ${error.message}`);
    } finally {
      movementPending.current = false;
      if (activeRef.current) setMovementLoading(false);
    }
  }

  function setCurrentDays(next) {
    daysRef.current = next;
    setDays(next);
  }

  function newId(kind) {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
    setErrors((previous) => ({ ...previous,
      [kind]: "Sichere Kennungen sind nicht verfügbar. Öffne die Anwendung über HTTPS." }));
    return null;
  }

  function dirty(updated) {
    return pickerDraftRef.current || linkDrafts.current.size > 0 || loggerDrafts.current.size > 0 ||
      kinds.some((kind) => isDirty(updated[kind]));
  }

  function changePickerDraft(changed) {
    pickerDraftRef.current = changed;
    setPickerDraft(changed);
    setPreview(null);
    onDirtyChange(dirty(daysRef.current));
  }

  function togglePicker(kind, sessionId) {
    if (busyRef.current) return;
    if (pickerDraftRef.current && !window.confirm("Die Übungsauswahl enthält ungespeicherte Eingaben. Verwerfen?")) return;
    changePickerDraft(false);
    setPicker((previous) => previous?.kind === kind && previous.sessionId === sessionId ? null : { kind, sessionId });
  }

  function setLinkDraft(sessionId, changed) {
    if (changed) linkDrafts.current.add(sessionId);
    else linkDrafts.current.delete(sessionId);
    setLinkDraftCount(linkDrafts.current.size);
    setPreview(null);
    onDirtyChange(dirty(daysRef.current));
  }

  function removeLoggerDraft(sessionId) {
    if (busyRef.current) return false;
    const warning = writeSessionDraft(draftOwner, date, sessionId, null);
    if (warning) {
      setDraftWarning(warning);
      return false;
    }
    setLoggerResets((previous) => ({ ...previous, [sessionId]: (previous[sessionId] ?? 0) + 1 }));
    return true;
  }

  function discardLoggerDraft(sessionId) {
    if (busyRef.current) return false;
    if (!sessionId || !loggerDrafts.current.has(sessionId)) return true;
    if (!window.confirm("Der Satzlogger enthält ungespeicherte Eingaben. Verwerfen?")) return false;
    return removeLoggerDraft(sessionId);
  }

  useEffect(() => {
    let active = true;
    daysRef.current = {};
    linkDrafts.current.clear();
    loggerDrafts.current.clear();
    pickerDraftRef.current = false;
    setDays({});
    setErrors({});
    setNotice("");
    setDraftWarning("");
    setConflictingDraft(null);
    setDestination("");
    setPreview(null);
    setMoveError("");
    setPlanBlocked(false);
    setActualBlocked(false);
    setLoggingSession(initialSessionId);
    setLinkDraftCount(0);
    setLoggerDraftCount(0);
    setLinkGeneration((value) => value + 1);
    setPicker(null);
    setPickerDraft(false);
    setRest(null);
    setStrategyCandidate(null);
    setEstimateCandidate(null);
    setEstimateError("");
    setEditingSport(null);
    kinds.forEach((kind) => {
      Promise.resolve().then(() => getJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`))
        .then((result) => loaded(kind, date, result))
        .then((result) => {
          if (active) {
            if (kind === "actuals" && draftOwner != null) {
              const local = readSessionDraft(draftOwner, date);
              if (local.error) {
                setDraftWarning(local.error);
                if (local.raw !== null) setConflictingDraft({ raw: local.raw });
              }
              if (local.value) {
                try {
                  const restored = loaded("actuals", date, { day: local.value.day, revision: 1 });
                  if (sameJson(restored.day, result.day)) {
                    const warning = writeSessionDraft(draftOwner, date, null, null);
                    if (warning) setDraftWarning(warning);
                  } else if (local.value.revision === result.revision) {
                    result = { ...result, day: restored.day };
                    setNotice("Lokaler Trainingsentwurf wiederhergestellt.");
                  } else {
                    setConflictingDraft(restored.day);
                    setDraftWarning("Der lokale Trainingsentwurf passt nicht zur aktuellen Serverrevision. Sichere ihn vor weiteren Änderungen.");
                  }
                } catch (error) {
                  console.warn("Lokaler Trainingsentwurf ist ungültig:", error);
                  setDraftWarning("Lokaler Trainingsentwurf ist ungültig und wurde nicht überschrieben.");
                  setConflictingDraft(local.value);
                }
              }
            }
            const next = { ...daysRef.current, [kind]: result };
            daysRef.current = next;
            setDays(next);
            onDirtyChange(dirty(next));
          }
        })
        .catch((error) => {
          if (active) setErrors((previous) => ({
            ...previous, [kind]: String(error?.message || error),
          }));
        });
    });
    return () => { active = false; onDirtyChange(false); };
  }, [date, draftOwner, getJson, initialSessionId, onDirtyChange]);

  function update(kind, change) {
    const current = daysRef.current;
    if (!current[kind] || current[kind].day.date !== date ||
        (busyRef.current && !(entryMode && kind === "actuals" && savingKindRef.current === "actuals")) ||
        (kind === "actuals" && conflictingDraft)) return false;
    const next = structuredClone(current[kind].day);
    if (change(next) === false) return false;
    if (kind === "actuals") {
      setDraftWarning(writeSessionDraft(draftOwner, date, null, { revision: current[kind].revision, day: next }));
    }
    const updated = { ...current, [kind]: { ...current[kind], day: next } };
    setCurrentDays(updated);
    if (kind === "actuals") setEstimateCandidate(null);
    if (kind === "actuals" && !actualBlocked) setErrors((previous) => ({ ...previous, actuals: "" }));
    onDirtyChange(dirty(updated));
    setNotice("");
    setPreview(null);
    return true;
  }

  async function save(kind, fromLogger = false) {
    if (busyRef.current || (kind === "plans" ? planBlocked : actualBlocked) ||
        !daysRef.current[kind] || daysRef.current[kind].day.date !== date ||
        (kind === "actuals" && conflictingDraft)) return false;
    if (picker?.kind === kind && pickerDraftRef.current) {
      setErrors((previous) => ({ ...previous, [kind]: "Übung zuerst hinzufügen oder Auswahl verwerfen." }));
      return false;
    }
    if (kind === "actuals" && !fromLogger && loggerDrafts.current.size) {
      setErrors((previous) => ({ ...previous, actuals: "Bitte zuerst die Eingaben im Satzlogger abschließen oder verwerfen." }));
      return false;
    }
    const invalid = invalidSessionDayField(kind, daysRef.current[kind].day,
      JSON.parse(daysRef.current[kind].baseline));
    if (invalid) {
      setErrors((previous) => ({ ...previous, [kind]: `Ungültiger Wert: ${invalid}.` }));
      return false;
    }
    busyRef.current = true;
    savingKindRef.current = kind;
    savingFromLoggerRef.current = fromLogger;
    draftsWrittenDuringSave.current.clear();
    setBusy(true);
    onBusyChange(true);
    setErrors((previous) => ({ ...previous, [kind]: "" }));
    try {
      const current = daysRef.current[kind];
      const result = await putJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`, current.day,
        { "If-Match": String(current.revision) });
      const saved = loaded(kind, date, result);
      if (saved.revision <= current.revision || !sameJson(JSON.parse(JSON.stringify(current.day)), saved.day)) {
        throw new Error("Gespeicherter Tag wurde nicht unverändert bestätigt.");
      }
      if (dateRef.current !== date) return false;
      const latest = daysRef.current[kind];
      const updatedDay = sameJson(latest.day, current.day) ? saved.day : latest.day;
      const updated = { ...daysRef.current, [kind]: { ...saved, day: updatedDay } };
      setCurrentDays(updated);
      onDirtyChange(dirty(updated));
      setPreview(null);
      setNotice(isDirty(updated[kind]) ? "" : `${label[kind]} gespeichert.`);
      if (kind === "actuals") {
        let warning = writeSessionDraft(draftOwner, date, null,
          isDirty(updated[kind]) ? { revision: saved.revision, day: updatedDay } : null);
        for (const sessionId of draftsWrittenDuringSave.current) {
          const draft = readSessionDraft(draftOwner, date, sessionId);
          if (draft.error) warning ||= draft.error;
          else if (draft.value?.revision === current.revision) {
            const draftWarning = writeSessionDraft(draftOwner, date, sessionId, { ...draft.value, revision: saved.revision });
            warning ||= draftWarning;
          } else if (draft.value) {
            warning ||= "Die Revision eines Satzentwurfs konnte nicht sicher aktualisiert werden.";
          }
        }
        setDraftWarning(warning);
      }
      return true;
    } catch (error) {
      if (dateRef.current !== date) return false;
      const uncertain = !Number.isInteger(error.status) || error.status === 408 || error.status >= 500;
      if (uncertain || error.status === 409) {
        if (kind === "plans") setPlanBlocked(true);
        else setActualBlocked(true);
      }
      setErrors((previous) => ({ ...previous,
        [kind]: uncertain
          ? "Speicherstand unklar. Lade den Tag neu und prüfe den gespeicherten Stand."
          : error.status === 409
          ? "Konflikt: Deine Eingaben sind erhalten. Lade den Tag neu, bevor du erneut speicherst."
          : `Nicht gespeichert: ${error.message}` }));
      return false;
    } finally {
      busyRef.current = false;
      savingKindRef.current = null;
      savingFromLoggerRef.current = false;
      draftsWrittenDuringSave.current.clear();
      setBusy(false);
      onBusyChange(false);
    }
  }

  useEffect(() => { saveRef.current = save; });
  useEffect(() => {
    if (!entryMode || !isDirty(days.actuals) || busy || actualBlocked || loggerDraftCount ||
        pickerDraft || errors.actuals) return undefined;
    const timer = setTimeout(() => saveRef.current?.("actuals"), 1200);
    return () => clearTimeout(timer);
  }, [entryMode, days.actuals, busy, actualBlocked, loggerDraftCount, pickerDraft, errors.actuals]);
  useEffect(() => {
    if (!entryMode) return undefined;
    const flush = () => {
      if (document.visibilityState === "hidden" && isDirty(daysRef.current.actuals) &&
          !busyRef.current && !actualBlocked && !loggerDrafts.current.size && !pickerDraftRef.current && !errors.actuals) {
        saveRef.current?.("actuals");
      }
    };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, [entryMode, actualBlocked, errors.actuals]);

  async function reload(kind) {
    if (busyRef.current) return;
    const localDrafts = kind === "actuals" ? listDayDraftKeys(draftOwner, date) : { keys: [], error: "" };
    if (localDrafts.error) {
      setDraftWarning(localDrafts.error);
      return;
    }
    if ((isDirty(daysRef.current[kind]) || (kind === "plans" && linkDrafts.current.size) ||
        (kind === "actuals" && (loggerDrafts.current.size || localDrafts.keys.length)) ||
        (picker?.kind === kind && pickerDraftRef.current)) &&
        !window.confirm("Deine Eingaben werden verworfen. Aktuellen Stand laden?")) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    try {
      const result = await getJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`);
      const reloaded = loaded(kind, date, result);
      if (dateRef.current !== date) return;
      if (kind === "actuals") {
        const warning = discardDayDrafts(localDrafts.keys);
        if (warning) {
          setDraftWarning(warning);
          return;
        }
        setDraftWarning("");
        setConflictingDraft(null);
      }
      const updated = { ...daysRef.current, [kind]: reloaded };
      setCurrentDays(updated);
      if (picker?.kind === kind) {
        pickerDraftRef.current = false;
        setPickerDraft(false);
        setPicker(null);
      }
      if (kind === "plans") {
        linkDrafts.current.clear();
        setLinkDraftCount(0);
        setLinkGeneration((value) => value + 1);
      }
      if (kind === "actuals") {
        loggerDrafts.current.clear();
        setLoggerDraftCount(0);
        setLoggingSession(null);
        setLoggerGeneration((value) => value + 1);
      }
      onDirtyChange(dirty(updated));
      setPreview(null);
      setErrors((previous) => ({ ...previous, [kind]: "" }));
      if (kind === "plans") setPlanBlocked(false);
      else setActualBlocked(false);
      setNotice(`${label[kind]} neu geladen.`);
    } catch (error) {
      if (dateRef.current !== date) return;
      setErrors((previous) => ({ ...previous, [kind]: `Nicht geladen: ${error.message}` }));
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function changeWorkoutLink(sessionId, link) {
    const current = daysRef.current.plans;
    if (busyRef.current || planBlocked || !current || current.revision < 1 || isDirty(current)) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setPreview(null);
    try {
      const result = await putJson(
        `/v2/sessions/plans/${encodeURIComponent(date)}/sessions/${encodeURIComponent(sessionId)}/workout-link`,
        { link }, { "If-Match": String(current.revision) });
      const saved = loaded("plans", date, result);
      if (saved.revision <= current.revision) throw new Error("Ungültiger Versionsstand vom Server.");
      const savedSession = saved.day.sessions.find((session) => session.session_id === sessionId);
      const savedLink = savedSession?.workout_link ?? null;
      if (!savedSession || (link === null ? savedLink !== null : !savedLink ||
          Object.keys(savedLink).length !== Object.keys(link).length ||
          Object.keys(link).some((key) => link[key] !== savedLink[key]))) {
        throw new Error("Die gespeicherte Referenz stimmt nicht mit der Anfrage überein.");
      }
      const expected = structuredClone(current.day);
      expected.sessions.find((session) => session.session_id === sessionId).workout_link = link;
      if (!sameJson(JSON.parse(JSON.stringify(expected)), saved.day)) {
        throw new Error("Der übrige Tagesplan wurde nicht unverändert bestätigt.");
      }
      if (dateRef.current !== date) return;
      const updated = { ...daysRef.current, plans: saved };
      setCurrentDays(updated);
      setLinkDraft(sessionId, false);
      setNotice("Workout-Referenz gespeichert. Das externe Ereignis wurde nicht geändert.");
    } catch (error) {
      if (dateRef.current === date) {
        setPlanBlocked(true);
        setErrors((previous) => ({ ...previous,
          plans: `Referenz nicht bestätigt: ${error.message} Lade den Plan neu und prüfe den Stand.` }));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function syncWorkout(sessionId, eventId, deleting = false, athleteId = null) {
    const current = daysRef.current.plans;
    if (busyRef.current || planBlocked || !current || isDirty(current) || dirty(daysRef.current)) {
      throw new Error("Speichere zuerst alle Änderungen.");
    }
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setPreview(null);
    try {
      const path = `/v2/sessions/plans/${encodeURIComponent(date)}/sessions/${encodeURIComponent(sessionId)}/workout-sync`;
      const before = current.day.sessions.find((session) => session.session_id === sessionId);
      const result = eventId != null
        ? await postJson(`${path}/reconcile`, { confirmed: true, event_id: eventId })
        : deleting
          ? await postJson(`${path}/delete`, { confirmed: true, athlete_id: athleteId, uid: before?.workout_link?.uid,
            event_id: before?.workout_link?.event_id }, { "If-Match": String(current.revision) })
          : await postJson(path, { confirmed: true }, { "If-Match": String(current.revision) });
      const saved = loaded("plans", date, result);
      const after = saved.day.sessions.find((session) => session.session_id === sessionId);
      const link = after?.workout_link;
      const expected = structuredClone(current.day);
      if (!before?.workout_link || !link || link.workout_id !== before.workout_link.workout_id ||
          (deleting
            ? !before.workout_link.uid || !Number.isSafeInteger(before.workout_link.event_id) ||
              Object.keys(link).length !== 1 || (eventId != null && eventId !== before.workout_link.event_id)
            : link.provider !== "intervals" || typeof link.uid !== "string" ||
              !Number.isSafeInteger(link.event_id) || link.event_id < 1 ||
              (before.workout_link.uid && (link.uid !== before.workout_link.uid ||
                link.event_id !== before.workout_link.event_id)) ||
              (eventId != null && link.event_id !== eventId))) {
        throw new Error("Ungültige bestätigte Ereignisidentität.");
      }
      expected.sessions.find((session) => session.session_id === sessionId).workout_link = link;
      if (saved.revision <= current.revision || !sameJson(JSON.parse(JSON.stringify(expected)), saved.day)) {
        throw new Error("Der übrige Tagesplan wurde nicht unverändert bestätigt.");
      }
      if (dateRef.current !== date) return;
      const updated = { ...daysRef.current, plans: saved };
      setCurrentDays(updated);
      onDirtyChange(dirty(updated));
      setNotice(deleting ? "Intervals-Ereignis gelöscht. Das lokale Workout bleibt erhalten."
        : "Intervals-Ereignis und lokale Zuordnung bestätigt.");
    } catch (error) {
      if (!Number.isInteger(error.status) && dateRef.current === date) {
        setPlanBlocked(true);
        setErrors((previous) => ({ ...previous, plans: "Übertragungsantwort unklar. Lade den Plan neu und prüfe den Status." }));
      }
      throw error;
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function previewMove() {
    const current = daysRef.current;
    if (busyRef.current || planBlocked || !current.plans || current.plans.revision < 1) return;
    if (dirty(current)) {
      setMoveError("Speichere zuerst alle Änderungen.");
      return;
    }
    if (!destination || destination === date) {
      setMoveError("Bitte wähle ein anderes Zieldatum.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setMoveError("");
    setPreview(null);
    try {
      const target = loaded("plans", destination,
        await getJson(`/v2/sessions/plans/${encodeURIComponent(destination)}`));
      const swap = target.revision > 0;
      const data = await postJson(`/v2/sessions/plans/${encodeURIComponent(date)}/move-preview`,
        { destination, targetRevision: target.revision, swap },
        { "If-Match": String(current.plans.revision) });
      if (!Array.isArray(data?.affectedLinks) || !data.affectedLinks.every(validMoveLink) ||
          typeof data.warning !== "string") {
        throw new Error("Ungültige Verschiebevorschau.");
      }
      if (dateRef.current === date) setPreview({
        destination, targetRevision: target.revision, sourceRevision: current.plans.revision,
        swap, affectedLinks: data.affectedLinks, targetSessions: target.day.sessions,
      });
    } catch (error) {
      if (dateRef.current === date) setMoveError(`Vorschau nicht verfügbar: ${error.message}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function confirmMove() {
    const current = daysRef.current;
    if (busyRef.current || planBlocked || !preview || !current.plans ||
        current.plans.revision !== preview.sourceRevision || dirty(current)) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setMoveError("");
    try {
      const result = await postJson(`/v2/sessions/plans/${encodeURIComponent(date)}/move`, {
        destination: preview.destination, targetRevision: preview.targetRevision,
        swap: preview.swap, affectedLinks: preview.affectedLinks,
      }, { "If-Match": String(preview.sourceRevision) });
      if (!result?.day || !Number.isSafeInteger(result.revision) || result.revision < 1 ||
          Boolean(result.swappedDay) !== preview.swap) throw new Error("Ungültige Serverantwort.");
      loaded("plans", preview.destination, { day: result.day, revision: result.revision });
      const source = loaded("plans", date, {
        day: result.swappedDay, revision: result.swappedRevision ?? 0,
      });
      if (dateRef.current !== date) return;
      const updated = { ...daysRef.current, plans: source };
      setCurrentDays(updated);
      onDirtyChange(dirty(updated));
      setPreview(null);
      setNotice(`Plan nach ${fmtDayMonth(preview.destination)} verschoben. Externe Ereignisse wurden nicht geändert.`);
    } catch (error) {
      if (dateRef.current === date) {
        setPreview(null);
        setPlanBlocked(true);
        setErrors((previous) => ({ ...previous,
          plans: `Verschieben nicht bestätigt: ${error.message} Lade den Plan neu und prüfe den Stand.` }));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  const planState = days.plans?.day.date === date ? days.plans : null;
  const actual = days.actuals?.day.date === date ? days.actuals.day : null;
  const planSessions = planState?.revision > 0 ? JSON.parse(planState.baseline).sessions : [];
  const savedPlan = planState?.revision > 0;
  const linked = new Set(actual?.sessions.map((session) => session.planned_session_id).filter(Boolean));

  function startPlannedSession(sessionId) {
    const planned = planSessions.find((item) => item.session_id === sessionId);
    if (!planned || !actual || actualBlocked || busyRef.current || isDirty(planState) || linked.has(sessionId)) return;
    if (sportTab(planned.sport) === "gym" && !discardLoggerDraft(loggingSession)) return;
    const prescriptions = planned.exercises.flatMap((exercise) => exercise.sets);
    if (prescriptions.some((item) => !item || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > 1000)) {
      setErrors((previous) => ({ ...previous, actuals: "Die gespeicherten Satzvorgaben sind ungültig. Lade den Plan neu." }));
      return;
    }
    const count = prescriptions.reduce((sum, prescription) => sum + prescription.count, 0);
    if (actual.sessions.length >= 50 || count > 2000) {
      setErrors((previous) => ({ ...previous, actuals: "Die Einheit überschreitet die technischen Grenzen für Einheiten oder Sätze." }));
      return;
    }
    const id = newId("actuals");
    if (!id) return;
    const sets = [];
    for (const exercise of planned.exercises) {
      for (const prescription of exercise.sets) {
        for (let i = 0; i < prescription.count; i += 1) {
          const setId = newId("actuals");
          if (!setId) return;
          sets.push({
            set_id: setId, recorded_name: exercise.recorded_name, type: prescription.type,
            ...Object.fromEntries(["exercise_id", "variant_id", "personal_exercise_id"]
              .filter((key) => exercise[key] != null).map((key) => [key, exercise[key]])),
          });
        }
      }
    }
    update("actuals", (day) => day.sessions.push({
      session_id: id, sport: planned.sport, planned_session_id: planned.session_id, sets,
    }));
    setSelectedSessionId(id);
    if (sportTab(planned.sport) === "gym") setLoggingSession(id);
    setNotice("Einheit vorbereitet. Die Werte werden erst beim Protokollieren erfasst.");
  }

  async function loadStrategy() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    try {
      const dashboard = await getTrainingDashboard(getJson, date);
      if (typeof dashboard?.plan_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(dashboard.plan_id) ||
          !Number.isSafeInteger(dashboard.masterplan_version) || dashboard.masterplan_version < 1) {
        throw new Error("Kein eindeutig versionierter Masterplan verfügbar.");
      }
      const phase = dashboard.macro_phase;
      if (phase?.phase_id != null &&
          (typeof phase.phase_id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(phase.phase_id))) {
        throw new Error("Ungültige Kennung der aktiven Phase.");
      }
      if (dateRef.current !== date) return;
      setStrategyCandidate({ plan_id: dashboard.plan_id, revision: dashboard.masterplan_version,
        ...(phase?.phase_id ? { phase_id: phase.phase_id } : {}),
        phaseName: typeof phase?.name === "string" ? phase.name : null });
      setErrors((previous) => ({ ...previous, plans: "" }));
    } catch (error) {
      if (dateRef.current === date) setErrors((previous) => ({ ...previous, plans: `Masterplan nicht geladen: ${error.message}` }));
    } finally {
      busyRef.current = false;
      if (activeRef.current) setBusy(false);
      onBusyChange(false);
    }
  }

  async function estimateNutrition() {
    if (busyRef.current || !daysRef.current.actuals) return;
    const nutrition = daysRef.current.actuals.day.nutrition;
    const fields = ["breakfast_desc", "lunch_desc", "dinner_desc", "snacks_desc"];
    if (!fields.some((field) => typeof nutrition?.[field] === "string" && nutrition[field].trim())) {
      setEstimateError("Bitte zuerst mindestens eine Mahlzeit beschreiben.");
      return;
    }
    if (fields.some((field) => nutrition?.[field] != null && typeof nutrition[field] !== "string")) {
      setEstimateError("Die gespeicherten Mahlzeiten haben ein unbekanntes Format.");
      return;
    }
    if (["totals_P_g", "totals_C_g", "totals_F_g", "totals_kcal"].some((field) =>
      nutrition?.[field] != null && (typeof nutrition[field] !== "number" || !Number.isFinite(nutrition[field])))) {
      setEstimateError("Gespeicherte Nährwerte haben ein unbekanntes Format und können nicht überschrieben werden.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setEstimateError("");
    setEstimateCandidate(null);
    try {
      const request = Object.fromEntries(fields.map((field) => [field, nutrition?.[field] ?? ""]));
      const { estimate } = await postJson("/nutrition/estimate", { nutrition: request });
      const totals = ["totals_P_g", "totals_C_g", "totals_F_g", "totals_kcal"];
      if (!estimate || totals.some((field) => typeof estimate[field] !== "number" ||
          !Number.isFinite(estimate[field]) || estimate[field] < 0)) throw new Error("Ungültige Schätzung.");
      const metadata = ["estimate_source", "estimate_at", "estimate_confidence_0_1", "estimate_notes"];
      if (["estimate_source", "estimate_at", "estimate_notes"].some((field) =>
        estimate[field] != null && typeof estimate[field] !== "string") ||
        (estimate.estimate_confidence_0_1 != null && (typeof estimate.estimate_confidence_0_1 !== "number" ||
          !Number.isFinite(estimate.estimate_confidence_0_1) ||
          estimate.estimate_confidence_0_1 < 0 || estimate.estimate_confidence_0_1 > 1))) {
        throw new Error("Ungültige Metadaten der Schätzung.");
      }
      const result = Object.fromEntries([...totals, ...metadata].filter((field) => estimate[field] != null)
        .map((field) => [field, estimate[field]]));
      if (dateRef.current === date && activeRef.current) setEstimateCandidate(result);
    } catch (error) {
      if (dateRef.current === date && activeRef.current) setEstimateError(`Schätzung fehlgeschlagen: ${error.message}`);
    } finally {
      busyRef.current = false;
      if (activeRef.current) setBusy(false);
      onBusyChange(false);
    }
  }

  function sessionDetails(kind, session, index) {
    const storedSport = ["strength", "cycling", "other"].includes(session.sport);
    const missingPlan = session.planned_session_id && !planSessions.some((item) => item.session_id === session.planned_session_id);
    return <details>
      <summary>Details</summary>
      <label>Sportart
        <select value={session.sport} aria-label={`Sportart, Einheit ${index + 1}`}
          onFocus={() => setEditingSport(session.session_id)} onBlur={() => setEditingSport(null)}
          onChange={(event) => update(kind, (day) => { day.sessions[index].sport = event.target.value; })}>
          {!storedSport ? <option value={session.sport}>{sportLabel(session.sport)} (bisheriger Wert)</option> : null}
          <option value="strength">Kraft</option>
          <option value="cycling">Rad</option>
          <option value="other">Weitere</option>
        </select>
      </label>
      {kind !== "actuals" || sportTab(session.sport) !== "other" ? <label>Dauer (Minuten)
        <input type="number" min="0" step="any" value={session.duration_min ?? ""}
          aria-label={`Dauer, Einheit ${index + 1}`}
          onChange={(event) => update(kind, (day) => { day.sessions[index].duration_min = numberOrNull(event.target.value); })} />
      </label> : null}
      <label>{kind === "plans" ? "Startzeit" : "Begonnen am"}
        <input value={(kind === "plans" ? session.start_time : session.started_at) ?? ""}
          aria-label={`${kind === "plans" ? "Startzeit" : "Begonnen am"}, Einheit ${index + 1}`}
          onChange={(event) => update(kind, (day) => {
            day.sessions[index][kind === "plans" ? "start_time" : "started_at"] = event.target.value || null;
          })} />
      </label>
      {kind === "plans" ? ["priority", "intensity", "rationale"].map((field) => (
        <label key={field}>{field === "priority" ? "Priorität" : field === "intensity" ? "Intensität" : "Begründung"}
          <input aria-label={`${field === "priority" ? "Priorität" : field === "intensity" ? "Intensität" : "Begründung"}, Einheit ${index + 1}`}
            value={session[field] ?? ""} onChange={(event) => update(kind, (day) => {
              day.sessions[index][field] = event.target.value || null;
            })} />
        </label>
      )) : null}
      {kind === "actuals" ? <>
        <label>Geplante Einheit
          <select value={session.planned_session_id ?? ""} aria-label={`Geplante Einheit, Einheit ${index + 1}`}
            onChange={(event) => update(kind, (day) => {
              day.sessions[index].planned_session_id = event.target.value || null;
            })}>
            <option value="">Nicht verknüpft</option>
            {missingPlan ? <option value={session.planned_session_id}>
              {planState ? "Der verknüpfte Plan ist nicht mehr vorhanden" : "Tagesplan nicht geladen"}
            </option> : null}
            {planSessions.map((item) => <option key={item.session_id} value={item.session_id}>
              {item.objective || sportLabel(item.sport)} · {fmtDayMonth(date)}
            </option>)}
          </select>
        </label>
        {sportTab(session.sport) !== "other" ? <label>Einheitsnotiz
          <input value={session.notes ?? ""} aria-label={`Einheitsnotiz, Einheit ${index + 1}`}
            onChange={(event) => update(kind, (day) => { day.sessions[index].notes = event.target.value || null; })} />
        </label> : null}
        {session.provider_activity ? <p>Aus einem Dienst importiert.</p> : null}
      </> : null}
      <button type="button" className="text-button" disabled={Boolean(session.workout_link || session.provider_activity ||
          (kind === "actuals" && conflictingDraft) ||
          (kind === "plans" && (linked.has(session.session_id) || linkDrafts.current.has(session.session_id))) ||
          (pickerDraft && picker?.kind === kind && picker.sessionId === session.session_id))}
        onClick={() => {
          if (busyRef.current || (kind === "actuals" && conflictingDraft)) return;
          if (window.confirm("Diese Einheit und ihre enthaltenen Angaben entfernen?")) {
            if (kind === "actuals" && !removeLoggerDraft(session.session_id)) return;
            update(kind, (day) => { day.sessions.splice(index, 1); });
          }
        }}>Einheit entfernen</button>
    </details>;
  }

  function dayFields(kind) {
    return <SessionDayFields kind={kind} day={days[kind].day}
      expanded={entryMode}
      visibleGroups={entryMode ? focus === "morning" ? ["Morgenwerte", "Körperumfänge"]
        : focus === "food" ? ["Ernährung", "Ergänzungen"] : [] : undefined}
      onChange={(path, value) => update(kind, (day) => {
        let target = day;
        for (const key of path.slice(0, -1)) {
          target[key] ??= {};
          target = target[key];
        }
        target[path.at(-1)] = value;
      })} />;
  }

  function addSession(kind, sport) {
    const id = newId(kind);
    if (!id) return;
    update(kind, (day) => {
      day.sessions.push(kind === "plans"
        ? { session_id: id, sport, exercises: [] }
        : { session_id: id, sport, sets: [] });
    });
    if (kind === "actuals") setSelectedSessionId(id);
  }

  const content = (
    <>
      {!entryMode ? <><div className="page-head"><h1>{fmtWeekdayShort(date)}, {fmtDayMonth(date)}</h1></div>
        <button type="button" className="text-button" onClick={onClose}>Zurück</button></> : null}
      {notice ? <p className="notice" role="status">{notice}</p> : null}
      {draftWarning ? <p className="notice is-error" role="alert">{draftWarning}</p> : null}
      {conflictingDraft && <details>
        <summary>Lokalen Trainingsentwurf zur Sicherung anzeigen</summary>
        <textarea readOnly aria-label="Lokaler Trainingsentwurf"
          value={typeof conflictingDraft === "string" ? conflictingDraft : JSON.stringify(conflictingDraft, null, 2)} />
        <button type="button" className="secondary" onClick={() => {
          if (!window.confirm("Lokalen Trainingsentwurf endgültig verwerfen?")) return;
          const warning = writeSessionDraft(draftOwner, date, null, null);
          setDraftWarning(warning);
          if (!warning) setConflictingDraft(null);
        }}>Lokalen Entwurf verwerfen</button>
      </details>}
      {movementError ? <p className="notice is-error" role="alert">{movementError}</p> : null}
      {entryMode && errors.plans ? <p className="notice">Der Tagesplan konnte nicht geladen werden: {errors.plans}</p> : null}
      {(entryMode ? ["actuals"] : planOnly ? ["plans"] : kinds).map((kind) => (
        <section className="block" key={kind}>
          {!entryMode ? <h2>{kind === "plans" ? "Training" : "Trainingseinträge"}</h2> : null}
          {errors[kind] ? <p className="notice is-error" role="alert">{errors[kind]}</p> : null}
          {errors[kind] ? <button type="button" className="secondary" disabled={busy} onClick={() => reload(kind)}>
            {label[kind]} neu laden
          </button> : null}
          {!days[kind] || days[kind].day.date !== date ? (!errors[kind] ? <p>Wird geladen …</p> : null) : (
            <fieldset className="session-editor-fields"
              disabled={(busy && !(entryMode && kind === "actuals" && savingKindRef.current === "actuals")) ||
                (kind === "plans" ? planBlocked : actualBlocked)}>
              {kind === "plans" ? <div className="form-section">
                <h3>Training hinzufügen</h3>
                <div className="button-row">
                  {[["strength", "Kraft"], ["cycling", "Rad"], ["other", "Weitere"]].map(([sport, name]) =>
                    <button className="secondary" type="button" key={sport} onClick={() => addSession(kind, sport)}>{name}</button>)}
                </div>
              </div> : dayFields(kind)}
              {entryMode && focus === "morning" && onOpenCheckin ? <button type="button" className="secondary wide"
                onClick={() => onOpenCheckin(date)}>Check-in mit Maßen und Fotos öffnen</button> : null}
              {kind === "actuals" && nutritionEstimateAvailable ? <div hidden={entryMode && focus !== "food"}>
                <p className="quiet">Für die Schätzung werden die Mahlzeitbeschreibungen an den konfigurierten externen Dienst gesendet.</p>
                <button type="button" className="secondary" onClick={estimateNutrition}>Makros schätzen</button>
                {estimateError ? <p className="notice is-error" role="alert">{estimateError}</p> : null}
                {estimateCandidate ? <div>
                  <p>Schätzung: {estimateCandidate.totals_P_g} g Protein · {estimateCandidate.totals_C_g} g Kohlenhydrate ·{" "}
                    {estimateCandidate.totals_F_g} g Fett · {estimateCandidate.totals_kcal} kcal.</p>
                  <button type="button" className="secondary" onClick={() => update("actuals", (day) => {
                    day.nutrition ??= {};
                    Object.assign(day.nutrition, estimateCandidate);
                  })}>Schätzung übernehmen</button>
                </div> : null}
              </div> : null}
              {entryMode && ["gym", "ride", "other"].includes(focus) ? planSessions
                .filter((session) => sportTab(session.sport) === focus).map((session) => (
                  <div key={session.session_id}>
                    <p>Geplant: {session.objective || sportLabel(session.sport)}{session.start_time ? ` · ${session.start_time}` : ""}</p>
                    <button type="button" className="secondary" disabled={!actual || actualBlocked || isDirty(planState) || linked.has(session.session_id)}
                      onClick={() => startPlannedSession(session.session_id)}>
                      {linked.has(session.session_id) ? "Einheit bereits erfasst" : "Training starten"}
                    </button>
                  </div>
                )) : null}
              {(kind !== "plans" && (!entryMode ? days[kind].day.sessions.length === 0
                : ["gym", "ride", "other"].includes(focus) &&
                  !days[kind].day.sessions.some((session) => sportTab(session.sport) === focus)))
                ? <p>Keine Einheiten.</p> : null}
              {days[kind].day.sessions.map((session, index) => (
                <section className="block" key={session.session_id}
                  hidden={entryMode && ((selectedSessionId && session.session_id !== selectedSessionId &&
                    session.planned_session_id !== selectedSessionId) ||
                    (editingSport !== session.session_id && sportTab(session.sport) !== focus))}>
                  <h3>{session.objective || sportLabel(session.sport)}</h3>
                  {kind === "plans" ? sessionDetails(kind, session, index) : null}
                  {kind === "plans" ? (
                    <>
                      <label>Ziel<input aria-label={`Ziel, Einheit ${index + 1}`} value={session.objective ?? ""} onChange={(event) => update(kind, (day) => {
                        day.sessions[index].objective = event.target.value || null;
                      })} /></label>
                      {session.exercises.map((exercise, exerciseIndex) => (
                        <div key={exerciseIndex}>
                          <label>Übung
                            <input aria-label={`Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                              value={exercise.recorded_name ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].exercises[exerciseIndex].recorded_name = event.target.value || null;
                            })} />
                          </label>
                          <div className="session-button-group">
                          <button type="button" className="secondary" disabled={movementLoading} onClick={(event) => openMovement(exercise, event.currentTarget)}>
                            Bewegung für {exercise.recorded_name || "Übung"} ansehen
                          </button>
                          {session.exercises.length > 1 ? [-1, 1].map((direction) => <button key={direction} type="button" className="secondary"
                            aria-label={`Übung ${index + 1}.${exerciseIndex + 1} nach ${direction < 0 ? "oben" : "unten"}`}
                            disabled={exerciseIndex + direction < 0 || exerciseIndex + direction >= session.exercises.length}
                            onClick={() => update(kind, (day) => {
                              const exercises = day.sessions[index].exercises;
                              const [moved] = exercises.splice(exerciseIndex, 1);
                              exercises.splice(exerciseIndex + direction, 0, moved);
                            })}>Nach {direction < 0 ? "oben" : "unten"}</button>) : null}
                          </div>
                          {exercise.sets.map((set, setIndex) => (
                            <div className="session-plan-set" key={setIndex}>
                              <label>Sätze
                                <input type="number" min="1" max="1000" value={set.count}
                                  aria-label={`Anzahl, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                  onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].exercises[exerciseIndex].sets[setIndex].count = Number(event.target.value);
                                  })} />
                              </label>
                              {["min", "max"].map((bound) => (
                                <label key={bound}>Wdh. {bound === "min" ? "von" : "bis"}
                                  <input type="number" min="0" step="any" value={set.reps?.[bound] ?? ""}
                                    aria-label={`Wiederholungen ${bound === "min" ? "mindestens" : "höchstens"}, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                    onChange={(event) => update(kind, (day) => {
                                      const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                      target.reps = { min: null, max: null, ...target.reps, [bound]: numberOrNull(event.target.value) };
                                    })} />
                                </label>
                              ))}
                              <label>{set.load?.unit && set.load.unit.toLowerCase() !== "kg" ? "Last" : "kg"}
                                <input type="number" min="0" step="any" value={set.load?.value ?? ""}
                                  aria-label={`Last, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                  onChange={(event) => update(kind, (day) => {
                                    const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                    target.load = { ...target.load, value: numberOrNull(event.target.value) };
                                  })} />
                              </label>
                              <label>RIR
                                <input type="number" min="0" step="any" value={set.rir ?? ""}
                                  aria-label={`RIR, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                  onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].exercises[exerciseIndex].sets[setIndex].rir = numberOrNull(event.target.value);
                                  })} />
                              </label>
                              <details><summary>Weitere Angaben</summary>
                              <label>Satzart
                                <select aria-label={`Satzart, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                  value={set.type ?? ""} onChange={(event) => update(kind, (day) => {
                                  day.sessions[index].exercises[exerciseIndex].sets[setIndex].type = event.target.value || null;
                                })}>{setTypes.map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select>
                              </label>
                              {["unit", "convention"].map((field) => (
                                <label key={field}>{field === "unit" ? "Einheit" : "Lastkonvention"}
                                  <input value={set.load?.[field] ?? ""}
                                    aria-label={`${field === "unit" ? "Einheit" : "Lastkonvention"}, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Training ${index + 1}`}
                                    onChange={(event) => update(kind, (day) => {
                                    const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                    target.load = { ...target.load, [field]: event.target.value || null };
                                  })} />
                                </label>
                              ))}
                                <label>Pause (Sekunden)
                                  <input type="number" min="0" step="any" value={set.rest_seconds ?? ""}
                                    aria-label={`Pause, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                    onChange={(event) => update(kind, (day) => {
                                      day.sessions[index].exercises[exerciseIndex].sets[setIndex].rest_seconds = numberOrNull(event.target.value);
                                    })} />
                                </label>
                              {["tempo", "notes", "legacy_text"].map((field) => (
                                <React.Fragment key={field}>
                                <label>{field === "tempo" ? "Tempo" : field === "notes" ? "Satznotiz" : "Ursprünglicher Vorgabetext"}
                                  <input value={set[field] ?? ""} aria-label={`${field === "tempo" ? "Tempo" : field === "notes" ? "Satznotiz" : "Ursprünglicher Vorgabetext"}, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                    aria-invalid={field === "tempo" && unreadableTempo(set.tempo) || undefined}
                                    aria-describedby={field === "tempo" ? `tempo-hint-${index}-${exerciseIndex}-${setIndex}` : undefined}
                                    onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].exercises[exerciseIndex].sets[setIndex][field] = event.target.value || null;
                                  })} />
                                </label>
                                {field === "tempo" && <TempoHint value={set.tempo} id={`tempo-hint-${index}-${exerciseIndex}-${setIndex}`} />}
                                </React.Fragment>
                              ))}
                              <label>Lastbezeichnung
                                <input value={set.load?.label ?? ""} aria-label={`Lastbezeichnung, Satz ${setIndex + 1}, Übung ${exerciseIndex + 1}, Einheit ${index + 1}`}
                                  onChange={(event) => update(kind, (day) => {
                                  const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                  target.load = { ...target.load, label: event.target.value || null };
                                })} />
                              </label>
                              </details>
                              <button type="button" className="text-button" onClick={() => update(kind, (day) => {
                                day.sessions[index].exercises[exerciseIndex].sets.splice(setIndex, 1);
                              })}>Satz entfernen</button>
                            </div>
                          ))}
                          <div className="session-button-group">
                          <button type="button" className="secondary" onClick={() => update(kind, (day) => {
                            day.sessions[index].exercises[exerciseIndex].sets.push({ type: null, count: 1 });
                          })}>Satzvorgabe hinzufügen</button>
                          <button type="button" className="text-button" onClick={() => update(kind, (day) => {
                            day.sessions[index].exercises.splice(exerciseIndex, 1);
                          })}>Übung entfernen</button>
                          </div>
                        </div>
                      ))}
                      <button type="button" className="secondary" onClick={() => togglePicker(kind, session.session_id)}>
                        {picker?.kind === kind && picker.sessionId === session.session_id
                          ? "Übungsauswahl schließen" : "Übung hinzufügen"}
                      </button>
                    </>
                  ) : (
                    <>
                      {sportTab(session.sport) === "other" ? <div className="session-activity-fields">
                        <label>Dauer (Minuten)
                          <input type="number" min="0" step="any" value={session.duration_min ?? ""}
                            aria-label={`Dauer, Einheit ${index + 1}`}
                            onChange={(event) => update(kind, (day) => {
                              day.sessions[index].duration_min = numberOrNull(event.target.value);
                            })} />
                        </label>
                        <label>Einheitsnotiz
                          <textarea rows="2" value={session.notes ?? ""} aria-label={`Einheitsnotiz, Einheit ${index + 1}`}
                            onChange={(event) => update(kind, (day) => {
                              day.sessions[index].notes = event.target.value || null;
                            })} />
                        </label>
                      </div> : null}
                      {["ride", "cycling", "bike", "rad"].includes(session.sport.trim().toLowerCase())
                        ? <SessionRideSection session={session} onUpdate={(change) => update(kind, (day) => {
                          const target = day.sessions.find((item) => item.session_id === session.session_id);
                          change(target);
                        })} /> : null}
                      {sportTab(session.sport) === "gym" ? (
                        <div ref={(element) => {
                          if (element) loggerRefs.current.set(session.session_id, element);
                          else loggerRefs.current.delete(session.session_id);
                        }}>
                        <SessionSetLogger key={`${session.session_id}-${loggerGeneration}-${loggerResets[session.session_id] ?? 0}`}
                          session={session} date={date} draftOwner={draftOwner}
                          getRevision={() => daysRef.current.actuals.revision}
                          plannedSession={planSessions.find((item) => item.session_id === session.planned_session_id)}
                          getJson={getJson} postJson={postJson} putJson={putJson}
                          busy={busy || actualBlocked || Boolean(conflictingDraft)} saveError={errors.actuals} draftWarning={draftWarning}
                          draftEditableWhileBusy={entryMode && savingKindRef.current === "actuals" && !savingFromLoggerRef.current}
                          onDraftWritten={(hasDrafts) => {
                            if (savingKindRef.current !== "actuals" || savingFromLoggerRef.current) return;
                            if (hasDrafts) draftsWrittenDuringSave.current.add(session.session_id);
                            else draftsWrittenDuringSave.current.delete(session.session_id);
                          }}
                          onDraftChange={(changed) => {
                            if (changed) loggerDrafts.current.add(session.session_id);
                            else loggerDrafts.current.delete(session.session_id);
                            setLoggerDraftCount(loggerDrafts.current.size);
                            onDirtyChange(dirty(daysRef.current));
                          }}
                          onNewId={() => newId("actuals")}
                          onOpenDetails={() => {
                            const details = setDetailsRefs.current.get(session.session_id);
                            if (details) details.open = true;
                          }}
                          restSince={rest?.sessionId === session.session_id ? rest.since : null}
                          restSeconds={rest?.sessionId === session.session_id ? rest.seconds : null}
                          restAnnouncements={rest?.sessionId === session.session_id && rest.announce}
                          onActiveSetChange={setActiveSetOpen}
                          onRestStart={(seconds, { announce }) => setRest({ sessionId: session.session_id, since: Date.now(), seconds, announce })}
                          onRestExtend={({ since, seconds }) => setRest((previous) =>
                            previous?.sessionId === session.session_id ? { ...previous, since, seconds } : previous)}
                          onRestCancel={() => setRest((previous) => previous?.sessionId === session.session_id ? { ...previous, announce: false } : previous)}
                          onUpdate={(change) => update("actuals", (day) => {
                            const target = day.sessions.find((item) => item.session_id === session.session_id);
                            return target ? change(target.sets) : false;
                          })}
                          onSave={() => save("actuals", true)} />
                        </div>
                      ) : null}
                      {(sportTab(session.sport) === "gym" || session.sets.length > 0) ? <SetDetails register={(element) => {
                        if (element) setDetailsRefs.current.set(session.session_id, element);
                        else setDetailsRefs.current.delete(session.session_id);
                      }} initialOpen={!session.sets.every(loggerCompatible)}>
                        <summary>Alle Sätze bearbeiten</summary>
                      {planSessions.find((item) => item.session_id === session.planned_session_id)?.exercises.length ? <div className="session-button-group">
                      {planSessions.find((item) => item.session_id === session.planned_session_id).exercises.map((exercise, exerciseIndex) => (
                        <button key={`${exerciseIndex}-${exercise.recorded_name}`} type="button" className="secondary" onClick={() => {
                          const id = newId(kind);
                          if (!id) return;
                          const { recorded_name, exercise_id, variant_id, personal_exercise_id } = exercise;
                          update(kind, (day) => day.sessions[index].sets.push({
                            set_id: id, recorded_name,
                            ...(exercise_id != null ? { exercise_id } : {}),
                            ...(variant_id != null ? { variant_id } : {}),
                            ...(personal_exercise_id != null ? { personal_exercise_id } : {}),
                          }));
                        }}>Satz aus Plan übernehmen: {exercise.recorded_name ?? "Übung ohne Namen"}</button>
                      ))}
                      </div> : null}
                      {session.sets.map((set, setIndex) => (
                        <div className="session-set-row" key={set.set_id}>
                          <p className="session-set-name">{set.recorded_name || "Übung fehlt"}</p>
                          <label>Wdh.<input type="number" min="0" aria-label={`Wiederholungen, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                            value={set.reps ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].reps = numberOrNull(event.target.value);
                            })} /></label>
                          <label>{set.load?.unit && set.load.unit.toLowerCase() !== "kg" ? "Last" : "kg"}
                            <LoadInput label={`Last, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                              value={set.load?.value} onChange={(value) => update(kind, (day) => {
                                const target = day.sessions[index].sets[setIndex];
                                const addUnit = value != null && target.load?.value == null && !target.load?.unit;
                                target.load = { ...(target.load ?? {}), value, ...(addUnit ? { unit: "kg" } : {}) };
                              })} /></label>
                          <label>RIR<input type="number" min="0" step="any" aria-label={`RIR, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                            value={set.rir ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].rir = numberOrNull(event.target.value);
                            })} /></label>
                          {set.load?.value != null && !set.load?.unit ? <div className="session-set-warning">
                            <span>Einheit fehlt</span>
                            <button type="button" className="text-button" onClick={() => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].load.unit = "kg";
                            })}>kg übernehmen</button>
                          </div> : null}
                          <SetDetails className="session-set-details" initialOpen={!loggerCompatible(set)}>
                            <summary>Weitere Angaben</summary>
                            <label>Übung<input value={set.recorded_name ?? ""} aria-label={`Übung, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                              onChange={(event) => update(kind, (day) => {
                                day.sessions[index].sets[setIndex].recorded_name = event.target.value || null;
                              })} /></label>
                            <label>Einheit<input value={set.load?.unit ?? ""} aria-label={`Einheit, Satz ${setIndex + 1}, Training ${index + 1}`}
                              onChange={(event) => update(kind, (day) => {
                                const target = day.sessions[index].sets[setIndex];
                                target.load = { ...(target.load ?? {}), unit: event.target.value || null };
                              })} /></label>
                            <label>Satzart<select value={set.type ?? ""} aria-label={`Satzart, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                              onChange={(event) => update(kind, (day) => {
                                day.sessions[index].sets[setIndex].type = event.target.value || null;
                              })}>
                              {set.type && !setTypes.some(([value]) => value === set.type) ? <option value={set.type}>Bisheriger Wert</option> : null}
                              {setTypes.map(([value, name]) => <option value={value} key={value}>{name}</option>)}
                            </select></label>
                            <label>Lastkonvention<input value={set.load?.convention ?? ""}
                              aria-label={`Lastkonvention, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                              onChange={(event) => update(kind, (day) => {
                                const target = day.sessions[index].sets[setIndex];
                                target.load = { ...target.load, convention: event.target.value || null };
                              })} /></label>
                            {["tempo", "notes"].map((field) => (
                              <label key={field}>{field === "tempo" ? "Tempo" : "Satznotiz"}
                                <input value={set[field] ?? ""} aria-label={`${field === "tempo" ? "Tempo" : "Satznotiz"}, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                                  onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].sets[setIndex][field] = event.target.value || null;
                                  })} />
                              </label>
                            ))}
                            <label>Lastbezeichnung
                              <input value={set.load?.label ?? ""} aria-label={`Lastbezeichnung, Satz ${setIndex + 1}, Einheit ${index + 1}`}
                                onChange={(event) => update(kind, (day) => {
                                  const target = day.sessions[index].sets[setIndex];
                                  target.load = { ...target.load, label: event.target.value || null };
                                })} />
                            </label>
                            <div className="session-button-group">
                            <button type="button" className="secondary" disabled={movementLoading}
                              onClick={(event) => openMovement(set, event.currentTarget)}>
                              Bewegung für {set.recorded_name || "Übung"} ansehen
                            </button>
                          <button type="button" className="secondary" onClick={() => update(kind, (day) => {
                            day.sessions[index].sets.splice(setIndex, 1);
                          })}>Satz entfernen</button>
                          <button type="button" className="secondary" hidden={entryMode && !["gym", "ride", "other"].includes(focus)} onClick={() => {
                            const id = newId(kind);
                            if (!id) return;
                            update(kind, (day) => {
                              const { recorded_name, exercise_id, variant_id, personal_exercise_id } = set;
                              day.sessions[index].sets.splice(setIndex + 1, 0, {
                                set_id: id, recorded_name,
                                ...(exercise_id != null ? { exercise_id } : {}),
                                ...(variant_id != null ? { variant_id } : {}),
                                ...(personal_exercise_id != null ? { personal_exercise_id } : {}),
                              });
                            });
                          }}>Weiterer Satz dieser Übung</button>
                          <button type="button" className="secondary" onClick={() => {
                            const planned = planSessions.find((item) => item.session_id === session.planned_session_id);
                            const seconds = sessionPlanSuggestions(session.sets, planned)[setIndex]?.rest_seconds ?? null;
                            setRest({ sessionId: session.session_id, since: Date.now(), seconds, announce: seconds != null });
                          }}>
                            Satz abgeschlossen · Pause starten
                          </button>
                          </div>
                          </SetDetails>
                        </div>
                      ))}
                      {rest?.sessionId === session.session_id &&
                        (sportTab(session.sport) !== "gym" ||
                          !session.sets.some((item) => loggerCompatible(item) &&
                            !(Number(item.reps) > 0 && item.load?.value != null)))
                        ? <RestTimer since={rest.since} plannedSeconds={rest.seconds}
                        announcementsEnabled={rest.announce && !activeSetOpen && loggingSession !== session.session_id &&
                          session.sets.some((item) => !(Number(item.reps) > 0 && item.load?.value != null))} /> : null}
                      <button type="button" className="secondary" onClick={() => {
                        const last = session.sets.at(-1);
                        if (!last || typeof last.recorded_name !== "string" || !last.recorded_name.trim()) {
                          if (sportTab(session.sport) === "gym") {
                            loggerRefs.current.get(session.session_id)?.querySelector(".add-exercise input")?.focus();
                          } else togglePicker(kind, session.session_id);
                          return;
                        }
                        const id = newId(kind);
                        if (id) update(kind, (day) => {
                          const { recorded_name, exercise_id, variant_id, personal_exercise_id } = last;
                          day.sessions[index].sets.push({ set_id: id, recorded_name,
                            ...(exercise_id != null ? { exercise_id } : {}),
                            ...(variant_id != null ? { variant_id } : {}),
                            ...(personal_exercise_id != null ? { personal_exercise_id } : {}) });
                        });
                      }}>Satz hinzufügen</button>
                      </SetDetails> : null}
                      {sportTab(session.sport) === "gym" ? <details>
                        <summary>Befinden und Notizen</summary>
                        <p>Volumen aus Lastangaben: {recordedVolume(session) == null
                          ? "nicht eindeutig berechenbar" : `${recordedVolume(session)} kg × Wdh.`}</p>
                        {session.measured == null || (typeof session.measured === "object" && !Array.isArray(session.measured)) ?
                          <GymFeedbackFields values={session.measured} explicitValues onChange={(path, value) => update(kind, (day) => {
                            const target = day.sessions.find((item) => item.session_id === session.session_id);
                            target.measured ??= {};
                            if (path.length === 1) target.measured[path[0]] = value;
                            else {
                              target.measured.feels ??= {};
                              target.measured.feels[path[1]] = value;
                            }
                          })} /> : <p className="notice is-error" role="alert">
                            Die gespeicherten Trainingswerte können hier nicht bearbeitet werden.
                          </p>}
                      </details> : null}
                      {sessionDetails(kind, session, index)}
                    </>
                  )}
                  {(kind === "actuals" && sportTab(session.sport) !== "gym" && session.sets.length > 0) ? <button type="button" className="secondary" onClick={() => togglePicker(kind, session.session_id)}>
                    {picker?.kind === kind && picker.sessionId === session.session_id
                      ? "Übungsauswahl schließen" : "Übung aus Bibliothek wählen"}
                  </button> : null}
                  {picker?.kind === kind && picker.sessionId === session.session_id ? (
                    <ExercisePicker getJson={getJson} postJson={postJson} putJson={putJson}
                      onDraftChange={changePickerDraft}
                      onBusyChange={(value) => { busyRef.current = value; setBusy(value); onBusyChange(value); }}
                      onAdd={({ exercise, ...refs }) => {
                        const id = kind === "actuals" ? newId(kind) : null;
                        if (kind === "actuals" && !id) return false;
                        pickerDraftRef.current = false;
                        setPickerDraft(false);
                        update(kind, (day) => {
                          const target = day.sessions.find((item) => item.session_id === session.session_id);
                          if (kind === "plans") target.exercises.push({ recorded_name: exercise, ...refs, sets: [] });
                          else target.sets.push({ set_id: id, recorded_name: exercise, ...refs });
                        });
                        setPicker(null);
                      }} />
                  ) : null}
                  {kind === "plans" ? <>
                    {session.workout_link ? <p>Workout verknüpft.
                      Externe Ereignisse werden nicht automatisch geändert.</p> : null}
                    {days.plans.revision > 0 ? <>
                      <SessionWorkoutLink key={`link-${linkGeneration}-${JSON.stringify(session.workout_link ?? null)}`} session={session}
                        disabled={busy || planBlocked || isDirty(days.plans)}
                        onDraftChange={(changed) => setLinkDraft(session.session_id, changed)}
                        onChange={(link) => changeWorkoutLink(session.session_id, link)} />
                      {sportTab(session.sport) === "ride" ? <SessionWorkoutSync
                        key={`sync-${linkGeneration}-${JSON.stringify(session.workout_link ?? null)}`}
                        session={session} date={date} getJson={getJson}
                        disabled={busy || planBlocked || isDirty(days.plans) || linkDraftCount > 0}
                        onSync={(eventId) => syncWorkout(session.session_id, eventId)}
                        onDelete={(eventId, athleteId) => syncWorkout(session.session_id, eventId, true, athleteId)}
                        onCancelPrepared={(operationId) => postJson(
                          `/v2/sessions/plans/${encodeURIComponent(date)}/sessions/${encodeURIComponent(session.session_id)}/workout-sync/cancel-prepared`,
                          { confirmed: true, operation_id: operationId })}
                        onManualRelease={(operationId) => postJson(
                          `/v2/sessions/plans/${encodeURIComponent(date)}/sessions/${encodeURIComponent(session.session_id)}/workout-sync/release`,
                          { confirmed: true, operation_id: operationId, provider_inspected: true,
                            prior_processes_stopped: true, acknowledge_delayed_write: true })} /> : null}
                      {isDirty(days.plans) ? <p>Plan vor dem Ändern der Workout-Referenz speichern.</p> : null}
                    </> : null}
                    {savedPlan ? planOnly ? <button type="button" className="secondary" disabled={isDirty(planState)}
                      onClick={() => onOpenEntry(date, sportTab(session.sport), session.session_id)}>Training erfassen</button>
                      : <button type="button" className="secondary"
                        disabled={!actual || actualBlocked || isDirty(planState) || linked.has(session.session_id)}
                        onClick={() => startPlannedSession(session.session_id)}>
                        {linked.has(session.session_id) ? "Einheit bereits erfasst" : "Training starten"}
                      </button> : null}
                  </> : null}
                </section>
              ))}
              {kind === "plans" ? <>
                {dayFields(kind)}
                <details>
                  <summary>Details</summary>
                  <h3>Trainingsphase</h3>
                  <p>{days.plans.day.strategy_ref ? "Trainingsphase verknüpft." : "Keine Trainingsphase verknüpft."}</p>
                  <p className="quiet">Beim Laden kann die erste Revision des ausgewählten Masterplans angelegt werden.</p>
                  <button type="button" className="secondary" onClick={loadStrategy}>Aktuellen Masterplan auswählen</button>
                  {strategyCandidate ? <div>
                    <p>{strategyCandidate.phaseName || "Aktueller Masterplan"}</p>
                    <button type="button" className="secondary" onClick={() => {
                      const reference = { plan_id: strategyCandidate.plan_id, revision: strategyCandidate.revision,
                        ...(strategyCandidate.phase_id ? { phase_id: strategyCandidate.phase_id } : {}) };
                      update("plans", (day) => { day.strategy_ref = reference; });
                      setStrategyCandidate(null);
                    }}>Diesen Masterplan verknüpfen</button>
                  </div> : null}
                  {days.plans.day.strategy_ref ? <button type="button" className="text-button" onClick={() => update("plans", (day) => {
                    day.strategy_ref = null;
                  })}>Trainingsphase entfernen</button> : null}
                </details>
              </> : null}
              {kind === "actuals" && loggerDraftCount ? <p className="notice">
                Nicht abgeschlossene Satzlogger-Eingaben werden erst nach „Satz fertig“ gespeichert.
              </p> : null}
              <div className="session-button-group">
              {kind === "actuals" && (!entryMode || ["gym", "ride", "other"].includes(focus)) ?
                <button type="button" className="secondary" onClick={() => addSession(kind,
                  entryMode && focus === "ride" ? "cycling" : entryMode && focus === "other" ? "other" : "strength")}>
                  {entryMode && focus === "ride" ? "Fahrt hinzufügen"
                    : entryMode && focus === "other" ? "Aktivität hinzufügen" : "Weiteres Krafttraining"}
                </button> : null}
              <button type="button" className="primary" onClick={() => save(kind)}>Speichern</button>
              </div>
            </fieldset>
          )}
        </section>
      ))}
      {!entryMode && planState?.revision > 0 ? (
        <section className="block session-move">
          <h2>Plan verschieben</h2>
          {linkDraftCount ? <p>Ungespeicherte Workout-Referenzen vor dem Verschieben speichern oder verwerfen.</p> : null}
          <label>Zieldatum <input type="date" value={destination} disabled={busy || planBlocked}
            onChange={(event) => { setDestination(event.target.value); setPreview(null); setMoveError(""); }} /></label>
          <button type="button" className="secondary" disabled={busy || planBlocked} onClick={previewMove}>Auswirkungen prüfen</button>
          {moveError ? <p className="notice is-error" role="alert">{moveError}</p> : null}
          {preview ? (
            <div>
              <p>{preview.swap ? "Am Ziel liegt ein Plan; die Tage werden getauscht." : "Der Plan wird verschoben."}</p>
              <p>Externe Ereignisse und absolvierte Einheiten werden nicht geändert. Der Providerstatus wurde nicht live geprüft.</p>
              {preview.affectedLinks.length ? preview.affectedLinks.map((item) => (
                <article key={`${item.from}-${item.session_id}`}>
                  <p>{(() => {
                    const match = (item.from === date ? planSessions : preview.targetSessions)
                      .find((session) => session.session_id === item.session_id);
                    return match?.objective || (match ? sportLabel(match.sport) : "Training");
                  })()}: {fmtDayMonth(item.from)} → {fmtDayMonth(item.to)}</p>
                  {item.workout_link ? <p>Workout verknüpft</p> : null}
                  {item.scheduled_event ? <p>Gespeichertes Ereignis: {fmtDayMonth(item.scheduled_event.date)}</p> : null}
                  {item.workout_link?.uid && !item.scheduled_event
                    ? <p>Für das Workout liegt keine lokale Ereigniszuordnung vor.</p> : null}
                  {item.linked_actuals?.map((actual) => (
                    <p key={`${actual.date}-${actual.session_id}`}>Verknüpfte Einheit: {fmtDayMonth(actual.date)}</p>
                  ))}
                </article>
              )) : <p>Keine gespeicherten Verknüpfungen betroffen.</p>}
              <div className="session-button-group">
                <button type="button" className="secondary" disabled={busy} onClick={confirmMove}>Verschieben bestätigen</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(null)}>Abbrechen</button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
      {movement ? <MovementDialog id={movement.id} tempo={movement.tempo} onClose={closeMovement}
        returnFocusRef={movementTrigger} /> : null}
    </>
  );
  return entryMode
    ? <EntryFormShell date={date} tab={focus} onPickTab={(next) => {
      if (next !== focus) setSelectedSessionId(null);
      onFocusChange(next);
    }} onClose={onClose} extraTab sessionEditor
      saveStatus={busy && savingKindRef.current === "actuals" ? "Wird gespeichert"
        : !days.actuals || errors.actuals || actualBlocked || conflictingDraft || dirty(days) || days.actuals.revision === 0
          ? "Nicht gespeichert" : "Gespeichert"}>{content}</EntryFormShell>
    : <div className="page session-planning">{content}</div>;
}

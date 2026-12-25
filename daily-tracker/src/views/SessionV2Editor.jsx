import React, { useCallback, useEffect, useRef, useState } from "react";
import SessionWorkoutLink from "../components/SessionWorkoutLink.jsx";
import ExercisePicker from "../components/ExercisePicker.jsx";
import RestTimer from "../components/RestTimer.jsx";
import SessionDayFields from "../components/SessionDayFields.jsx";
import { invalidSessionDayField } from "../helpers/sessionDayFields.js";
import { closeHistoryOverlay, openHistoryOverlay } from "../hooks/useViewHistory.js";
import { findExercise } from "../movement/exerciseIndex.js";
import { movementFor } from "../movement/movementFor.js";
import MovementDialog from "../movement/MovementDialog.jsx";

const kinds = ["plans", "actuals"];
const movementOverlay = "session-v2-movement";
const version = { plans: "DAY_PLAN v2", actuals: "DAILY_ACTUALS v2" };
const label = { plans: "Plan", actuals: "Erfasst" };
const setTypes = [["", "Unbekannt"], ["warm-up", "Aufwärmen"], ["working", "Arbeitssatz"],
  ["top", "Top-Satz"], ["backoff", "Backoff"], ["drop", "Drop"], ["rest-pause", "Rest-Pause"]];
const emptyDay = (kind, date) => kind === "plans"
  ? { version: version.plans, date, status: "planned", sessions: [] }
  : { version: version.actuals, date, sessions: [] };
const isDirty = (item) => item?.day && JSON.stringify(item.day) !== item.baseline;
const numberOrNull = (value) => value === "" ? null : Number(value);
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

export default function SessionV2Editor({ date, getJson, putJson, postJson, onDirtyChange, onBusyChange, onClose }) {
  const [days, setDays] = useState({});
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [destination, setDestination] = useState("");
  const [preview, setPreview] = useState(null);
  const [moveError, setMoveError] = useState("");
  const [planBlocked, setPlanBlocked] = useState(false);
  const [linkDraftCount, setLinkDraftCount] = useState(0);
  const [linkGeneration, setLinkGeneration] = useState(0);
  const [picker, setPicker] = useState(null);
  const [pickerDraft, setPickerDraft] = useState(false);
  const [rest, setRest] = useState(null);
  const [movement, setMovement] = useState(null);
  const [movementError, setMovementError] = useState("");
  const [movementLoading, setMovementLoading] = useState(false);
  const movementTrigger = useRef(null);
  const movementPending = useRef(false);
  const activeRef = useRef(false);
  const busyRef = useRef(false);
  const daysRef = useRef({});
  const linkDrafts = useRef(new Set());
  const pickerDraftRef = useRef(false);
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
    return pickerDraftRef.current || linkDrafts.current.size > 0 || kinds.some((kind) => isDirty(updated[kind]));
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

  useEffect(() => {
    let active = true;
    daysRef.current = {};
    linkDrafts.current.clear();
    pickerDraftRef.current = false;
    setDays({});
    setErrors({});
    setNotice("");
    setDestination("");
    setPreview(null);
    setMoveError("");
    setPlanBlocked(false);
    setLinkDraftCount(0);
    setLinkGeneration((value) => value + 1);
    setPicker(null);
    setPickerDraft(false);
    setRest(null);
    kinds.forEach((kind) => {
      Promise.resolve().then(() => getJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`))
        .then((result) => loaded(kind, date, result))
        .then((result) => {
          if (active) {
            const next = { ...daysRef.current, [kind]: result };
            daysRef.current = next;
            setDays(next);
          }
        })
        .catch((error) => {
          if (active) setErrors((previous) => ({
            ...previous, [kind]: String(error?.message || error),
          }));
        });
    });
    return () => { active = false; onDirtyChange(false); };
  }, [date, getJson, onDirtyChange]);

  function update(kind, change) {
    const current = daysRef.current;
    if (!current[kind] || current[kind].day.date !== date || busyRef.current) return;
    const next = structuredClone(current[kind].day);
    change(next);
    const updated = { ...current, [kind]: { ...current[kind], day: next } };
    setCurrentDays(updated);
    onDirtyChange(dirty(updated));
    setNotice("");
    setPreview(null);
  }

  async function save(kind) {
    if (busyRef.current || !daysRef.current[kind] || daysRef.current[kind].day.date !== date) return;
    if (picker?.kind === kind && pickerDraftRef.current) {
      setErrors((previous) => ({ ...previous, [kind]: "Übung zuerst hinzufügen oder Auswahl verwerfen." }));
      return;
    }
    const invalid = invalidSessionDayField(kind, daysRef.current[kind].day,
      JSON.parse(daysRef.current[kind].baseline));
    if (invalid) {
      setErrors((previous) => ({ ...previous, [kind]: `Ungültiger Wert: ${invalid}.` }));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setErrors((previous) => ({ ...previous, [kind]: "" }));
    try {
      const current = daysRef.current[kind];
      const result = await putJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`, current.day,
        { "If-Match": String(current.revision) });
      const saved = loaded(kind, date, result);
      if (saved.revision <= current.revision) throw new Error("Ungültiger Versionsstand vom Server.");
      if (dateRef.current !== date) return;
      const updated = { ...daysRef.current, [kind]: saved };
      setCurrentDays(updated);
      onDirtyChange(dirty(updated));
      setPreview(null);
      setNotice(`${label[kind]} gespeichert.`);
    } catch (error) {
      if (dateRef.current !== date) return;
      setErrors((previous) => ({ ...previous,
        [kind]: error.status === 409
          ? "Konflikt: Deine Eingaben sind erhalten. Lade den Tag neu, bevor du erneut speicherst."
          : `Nicht gespeichert: ${error.message}` }));
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  async function reload(kind) {
    if (busyRef.current) return;
    if ((isDirty(daysRef.current[kind]) || (kind === "plans" && linkDrafts.current.size) ||
        (picker?.kind === kind && pickerDraftRef.current)) &&
        !window.confirm("Deine Eingaben werden verworfen. Aktuellen Stand laden?")) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    try {
      const result = await getJson(`/v2/sessions/${kind}/${encodeURIComponent(date)}`);
      const reloaded = loaded(kind, date, result);
      if (dateRef.current !== date) return;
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
      onDirtyChange(dirty(updated));
      setPreview(null);
      setErrors((previous) => ({ ...previous, [kind]: "" }));
      if (kind === "plans") setPlanBlocked(false);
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
        swap, affectedLinks: data.affectedLinks,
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
      setNotice(`Plan nach ${preview.destination} verschoben. Externe Ereignisse wurden nicht geändert.`);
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
  return (
    <div className="page">
      <div className="page-head"><h1>Einheiten · {date}</h1></div>
      <button type="button" className="text-button" onClick={onClose}>Zurück</button>
      {notice ? <p className="notice" role="status">{notice}</p> : null}
      {movementError ? <p className="notice is-error" role="alert">{movementError}</p> : null}
      {kinds.map((kind) => (
        <section className="block" key={kind}>
          <h2>{label[kind]}</h2>
          {errors[kind] ? <p className="notice is-error" role="alert">{errors[kind]}</p> : null}
          {errors[kind] ? <button type="button" disabled={busy} onClick={() => reload(kind)}>
            {label[kind]} neu laden
          </button> : null}
          {!days[kind] || days[kind].day.date !== date ? (!errors[kind] ? <p>Wird geladen …</p> : null) : (
            <fieldset disabled={busy || (kind === "plans" && planBlocked)}>
              <SessionDayFields kind={kind} day={days[kind].day} onChange={(path, value) => update(kind, (day) => {
                let target = day;
                for (const key of path.slice(0, -1)) {
                  target[key] ??= {};
                  target = target[key];
                }
                target[path.at(-1)] = value;
              })} />
              {days[kind].day.sessions.length === 0 ? <p>Keine Einheiten.</p> : null}
              {days[kind].day.sessions.map((session, index) => (
                <section className="block" key={session.session_id}>
                  <h3>{label[kind]} {index + 1}</h3>
                  <label>Sportart {index + 1}
                    <input value={session.sport} maxLength={100} onChange={(event) => update(kind, (day) => {
                      day.sessions[index].sport = event.target.value;
                    })} />
                  </label>
                  <label>Dauer in Minuten {kind === "plans" ? "Plan" : "Erfasst"} {index + 1}
                    <input type="number" min="0" step="any" value={session.duration_min ?? ""}
                      onChange={(event) => update(kind, (day) => {
                        day.sessions[index].duration_min = numberOrNull(event.target.value);
                      })} />
                  </label>
                  <label>{kind === "plans" ? "Startzeit" : "Begonnen am"} {index + 1}
                    <input value={(kind === "plans" ? session.start_time : session.started_at) ?? ""}
                      onChange={(event) => update(kind, (day) => {
                        day.sessions[index][kind === "plans" ? "start_time" : "started_at"] = event.target.value || null;
                      })} />
                  </label>
                  {kind === "plans" ? (
                    <>
                      <label>Ziel {index + 1}<input value={session.objective ?? ""} onChange={(event) => update(kind, (day) => {
                        day.sessions[index].objective = event.target.value || null;
                      })} /></label>
                      {["priority", "intensity", "rationale"].map((field) => (
                        <label key={field}>{field === "priority" ? "Priorität" : field === "intensity" ? "Intensität" : "Begründung"} {index + 1}
                          <input value={session[field] ?? ""} onChange={(event) => update(kind, (day) => {
                            day.sessions[index][field] = event.target.value || null;
                          })} />
                        </label>
                      ))}
                      {session.workout_link ? <p>Workout verknüpft: {session.workout_link.workout_id}.
                        Externe Ereignisse werden nicht automatisch geändert.</p> : null}
                      {days.plans.revision > 0 ? <>
                        <SessionWorkoutLink key={`${linkGeneration}-${JSON.stringify(session.workout_link ?? null)}`} session={session}
                          disabled={busy || planBlocked || isDirty(days.plans)}
                          onDraftChange={(changed) => setLinkDraft(session.session_id, changed)}
                          onChange={(link) => changeWorkoutLink(session.session_id, link)} />
                        {isDirty(days.plans) ? <p>Plan vor dem Ändern der Workout-Referenz speichern.</p> : null}
                      </> : null}
                      {session.exercises.map((exercise, exerciseIndex) => (
                        <div key={exerciseIndex}>
                          <label>Übung {index + 1}.{exerciseIndex + 1}
                            <input value={exercise.recorded_name ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].exercises[exerciseIndex].recorded_name = event.target.value || null;
                            })} />
                          </label>
                          <button type="button" disabled={movementLoading} onClick={(event) => openMovement(exercise, event.currentTarget)}>
                            Bewegung für {exercise.recorded_name || "Übung"} ansehen
                          </button>
                          {exercise.sets.map((set, setIndex) => (
                            <div key={setIndex}>
                              <label>Satzart {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                <select value={set.type ?? ""} onChange={(event) => update(kind, (day) => {
                                  day.sessions[index].exercises[exerciseIndex].sets[setIndex].type = event.target.value || null;
                                })}>{setTypes.map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select>
                              </label>
                              <label>Anzahl {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                <input type="number" min="1" max="1000" value={set.count}
                                  onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].exercises[exerciseIndex].sets[setIndex].count = Number(event.target.value);
                                  })} />
                              </label>
                              {["min", "max"].map((bound) => (
                                <label key={bound}>Wiederholungen {bound} {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                  <input type="number" min="0" step="any" value={set.reps?.[bound] ?? ""}
                                    onChange={(event) => update(kind, (day) => {
                                      const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                      target.reps = { min: null, max: null, ...target.reps, [bound]: numberOrNull(event.target.value) };
                                    })} />
                                </label>
                              ))}
                              <label>Last {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                <input type="number" min="0" step="any" value={set.load?.value ?? ""}
                                  onChange={(event) => update(kind, (day) => {
                                    const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                    target.load = { ...target.load, value: numberOrNull(event.target.value) };
                                  })} />
                              </label>
                              {["unit", "convention"].map((field) => (
                                <label key={field}>{field === "unit" ? "Einheit" : "Lastkonvention"} {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                  <input value={set.load?.[field] ?? ""} onChange={(event) => update(kind, (day) => {
                                    const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                    target.load = { ...target.load, [field]: event.target.value || null };
                                  })} />
                                </label>
                              ))}
                              {["rir", "rest_seconds"].map((field) => (
                                <label key={field}>{field === "rir" ? "RIR" : "Pause (Sekunden)"} {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                  <input type="number" min="0" step="any" value={set[field] ?? ""}
                                    onChange={(event) => update(kind, (day) => {
                                      day.sessions[index].exercises[exerciseIndex].sets[setIndex][field] = numberOrNull(event.target.value);
                                    })} />
                                </label>
                              ))}
                              {["tempo", "notes", "legacy_text"].map((field) => (
                                <label key={field}>{field === "tempo" ? "Tempo" : field === "notes" ? "Satznotiz" : "Ursprünglicher Vorgabetext"} {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                  <input value={set[field] ?? ""} onChange={(event) => update(kind, (day) => {
                                    day.sessions[index].exercises[exerciseIndex].sets[setIndex][field] = event.target.value || null;
                                  })} />
                                </label>
                              ))}
                              <label>Lastbezeichnung {index + 1}.{exerciseIndex + 1}.{setIndex + 1}
                                <input value={set.load?.label ?? ""} onChange={(event) => update(kind, (day) => {
                                  const target = day.sessions[index].exercises[exerciseIndex].sets[setIndex];
                                  target.load = { ...target.load, label: event.target.value || null };
                                })} />
                              </label>
                              <button type="button" onClick={() => update(kind, (day) => {
                                day.sessions[index].exercises[exerciseIndex].sets.splice(setIndex, 1);
                              })}>Satzvorgabe entfernen</button>
                            </div>
                          ))}
                          <button type="button" onClick={() => update(kind, (day) => {
                            day.sessions[index].exercises[exerciseIndex].sets.push({ type: null, count: 1 });
                          })}>Satzvorgabe hinzufügen</button>
                          <button type="button" onClick={() => update(kind, (day) => {
                            day.sessions[index].exercises.splice(exerciseIndex, 1);
                          })}>Übung entfernen</button>
                        </div>
                      ))}
                      <button type="button" onClick={() => update(kind, (day) => {
                        day.sessions[index].exercises.push({ recorded_name: null, sets: [] });
                      })}>Übung hinzufügen</button>
                    </>
                  ) : (
                    <>
                      <label>Geplante Einheit {index + 1}
                        <select value={session.planned_session_id ?? ""} onChange={(event) => update(kind, (day) => {
                          day.sessions[index].planned_session_id = event.target.value || null;
                        })}>
                          <option value="">Nicht verknüpft</option>
                          {session.planned_session_id && !planSessions.some((item) => item.session_id === session.planned_session_id)
                            ? <option value={session.planned_session_id}>Bestehende Verknüpfung: {session.planned_session_id}</option> : null}
                          {planSessions.map((item) => (
                            <option key={item.session_id} value={item.session_id}>{item.sport} · {item.session_id}</option>
                          ))}
                        </select>
                      </label>
                      {!savedPlan ? <p>Speichere den Plan, um eine Einheit zu verknüpfen.</p> : null}
                      <label>Einheitsnotiz {index + 1}
                        <input value={session.notes ?? ""} onChange={(event) => update(kind, (day) => {
                          day.sessions[index].notes = event.target.value || null;
                        })} />
                      </label>
                      {session.provider_activity ? <p>Import: {session.provider_activity.provider} · {session.provider_activity.external_id}</p> : null}
                      {planSessions.find((item) => item.session_id === session.planned_session_id)?.exercises.map((exercise, exerciseIndex) => (
                        <button key={`${exerciseIndex}-${exercise.recorded_name}`} type="button" onClick={() => {
                          const id = newId(kind);
                          if (!id) return;
                          const { recorded_name, exercise_id, variant_id, personal_exercise_id } = exercise;
                          update(kind, (day) => day.sessions[index].sets.push({
                            set_id: id, recorded_name,
                            ...(exercise_id != null ? { exercise_id } : {}),
                            ...(variant_id != null ? { variant_id } : {}),
                            ...(personal_exercise_id != null ? { personal_exercise_id } : {}),
                          }));
                        }}>Satz aus Plan übernehmen: {exercise.recorded_name ?? "Unbekannte Übung"}</button>
                      ))}
                      {session.sets.map((set, setIndex) => (
                        <div key={set.set_id}>
                          <label>Übung {index + 1}.{setIndex + 1}<input value={set.recorded_name ?? ""}
                            onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].recorded_name = event.target.value || null;
                            })} /></label>
                          <button type="button" disabled={movementLoading} onClick={(event) => openMovement(set, event.currentTarget)}>
                            Bewegung für {set.recorded_name || "Übung"} ansehen
                          </button>
                          <label>Wiederholungen {index + 1}.{setIndex + 1}<input type="number" min="0"
                            value={set.reps ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].reps = numberOrNull(event.target.value);
                            })} /></label>
                          <label>Last {index + 1}.{setIndex + 1}<input type="number" min="0" step="any"
                            value={set.load?.value ?? ""} onChange={(event) => update(kind, (day) => {
                              const target = day.sessions[index].sets[setIndex];
                              target.load = { ...(target.load ?? {}), value: numberOrNull(event.target.value) };
                            })} /></label>
                          <label>Einheit {index + 1}.{setIndex + 1}<input value={set.load?.unit ?? ""}
                            onChange={(event) => update(kind, (day) => {
                              const target = day.sessions[index].sets[setIndex];
                              target.load = { ...(target.load ?? {}), unit: event.target.value || null };
                            })} /></label>
                          <label>Satzart {index + 1}.{setIndex + 1}<select value={set.type ?? ""}
                            onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].type = event.target.value || null;
                            })}>{setTypes.map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select>
                          </label>
                          <label>Lastkonvention {index + 1}.{setIndex + 1}<input value={set.load?.convention ?? ""}
                            onChange={(event) => update(kind, (day) => {
                              const target = day.sessions[index].sets[setIndex];
                              target.load = { ...target.load, convention: event.target.value || null };
                            })} /></label>
                          <label>RIR {index + 1}.{setIndex + 1}<input type="number" min="0" step="any"
                            value={set.rir ?? ""} onChange={(event) => update(kind, (day) => {
                              day.sessions[index].sets[setIndex].rir = numberOrNull(event.target.value);
                            })} /></label>
                          {["tempo", "notes"].map((field) => (
                            <label key={field}>{field === "tempo" ? "Tempo" : "Satznotiz"} {index + 1}.{setIndex + 1}
                              <input value={set[field] ?? ""} onChange={(event) => update(kind, (day) => {
                                day.sessions[index].sets[setIndex][field] = event.target.value || null;
                              })} />
                            </label>
                          ))}
                          <label>Lastbezeichnung {index + 1}.{setIndex + 1}
                            <input value={set.load?.label ?? ""} onChange={(event) => update(kind, (day) => {
                              const target = day.sessions[index].sets[setIndex];
                              target.load = { ...target.load, label: event.target.value || null };
                            })} />
                          </label>
                          <button type="button" onClick={() => update(kind, (day) => {
                            day.sessions[index].sets.splice(setIndex, 1);
                          })}>Satz entfernen</button>
                          <button type="button" onClick={() => {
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
                          <button type="button" onClick={() => setRest({ sessionId: session.session_id, since: Date.now() })}>
                            Satz abgeschlossen · Pause starten
                          </button>
                        </div>
                      ))}
                      {rest?.sessionId === session.session_id ? <RestTimer since={rest.since} /> : null}
                      <p className="quiet">Erfasste Sätze bleiben ein Entwurf, bis der Ist-Tag gespeichert wird.</p>
                      <button type="button" onClick={() => {
                        const id = newId(kind);
                        if (id) update(kind, (day) => { day.sessions[index].sets.push({ set_id: id, recorded_name: null }); });
                      }}>Satz hinzufügen</button>
                    </>
                  )}
                  <button type="button" onClick={() => togglePicker(kind, session.session_id)}>
                    {picker?.kind === kind && picker.sessionId === session.session_id
                      ? "Übungsauswahl schließen" : "Übung aus Bibliothek wählen"}
                  </button>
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
                  <button type="button" disabled={Boolean(session.workout_link || session.provider_activity ||
                      (kind === "plans" && (linked.has(session.session_id) || linkDrafts.current.has(session.session_id))) ||
                      (pickerDraft && picker?.kind === kind && picker.sessionId === session.session_id))}
                    onClick={() => update(kind, (day) => { day.sessions.splice(index, 1); })}>
                    Einheit entfernen
                  </button>
                </section>
              ))}
              <button type="button" onClick={() => {
                const id = newId(kind);
                if (!id) return;
                update(kind, (day) => {
                  day.sessions.push(kind === "plans"
                    ? { session_id: id, sport: "strength", exercises: [] }
                    : { session_id: id, sport: "strength", sets: [] });
                });
              }}>Einheit hinzufügen</button>
              <button type="button" className="primary" onClick={() => save(kind)}>{label[kind]} speichern</button>
            </fieldset>
          )}
        </section>
      ))}
      {planState?.revision > 0 ? (
        <section className="block">
          <h2>Plan verschieben</h2>
          {linkDraftCount ? <p>Ungespeicherte Workout-Referenzen vor dem Verschieben speichern oder verwerfen.</p> : null}
          <label>Zieldatum <input type="date" value={destination} disabled={busy || planBlocked}
            onChange={(event) => { setDestination(event.target.value); setPreview(null); setMoveError(""); }} /></label>
          <button type="button" disabled={busy || planBlocked} onClick={previewMove}>Auswirkungen prüfen</button>
          {moveError ? <p className="notice is-error" role="alert">{moveError}</p> : null}
          {preview ? (
            <div>
              <p>{preview.swap ? "Am Ziel liegt ein Plan; die Tage werden getauscht." : "Der Plan wird verschoben."}</p>
              <p>Externe Ereignisse und absolvierte Einheiten werden nicht geändert. Der Providerstatus wurde nicht live geprüft.</p>
              {preview.affectedLinks.length ? preview.affectedLinks.map((item) => (
                <article key={`${item.from}-${item.session_id}`}>
                  <p>Einheit {item.session_id}: {item.from} → {item.to}</p>
                  {item.workout_link ? <p>Workout: {item.workout_link.workout_id}
                    {item.workout_link.uid ? ` · UID ${item.workout_link.uid} · Ereignis ${item.workout_link.event_id}` : ""}</p> : null}
                  {item.scheduled_event ? <p>Gespeichertes Ereignis: {item.scheduled_event.event_id} · {item.scheduled_event.date}</p> : null}
                  {item.workout_link?.uid && !item.scheduled_event
                    ? <p>Für die UID liegt keine lokale Ereigniszuordnung vor.</p> : null}
                  {item.linked_actuals?.map((actual) => (
                    <p key={`${actual.date}-${actual.session_id}`}>Verknüpfte Einheit: {actual.session_id} · {actual.date}</p>
                  ))}
                </article>
              )) : <p>Keine gespeicherten Verknüpfungen betroffen.</p>}
              <button type="button" disabled={busy} onClick={confirmMove}>Verschieben bestätigen</button>
              <button type="button" disabled={busy} onClick={() => setPreview(null)}>Abbrechen</button>
            </div>
          ) : null}
          {movement ? <MovementDialog id={movement.id} tempo={movement.tempo} onClose={closeMovement}
            returnFocusRef={movementTrigger} /> : null}
        </section>
      ) : null}
    </div>
  );
}

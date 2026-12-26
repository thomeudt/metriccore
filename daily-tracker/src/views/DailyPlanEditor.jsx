import React, { useEffect, useMemo, useRef, useState } from "react";
import { fmtDayMonth } from "../helpers/format.js";
import { entryData, entryDate } from "../helpers/sessions.js";
import { lastMatchingTargets, newDayPlan } from "../helpers/dayPlanEditor.js";
import { Shapes } from "../components/Shape.jsx";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import { getTrainingDashboard } from "../helpers/trainingDashboard.js";
import TempoHint from "../components/TempoHint.jsx";
import { unreadableTempo } from "../movement/tempo.js";

const emptyTarget = () => ({ exercise: "", sets: "", load: "", RIR: "", tempo: "" });
const rideFields = [
  ["duration_min", "Dauer (Minuten)"], ["NP_W", "Watt"], ["cadence_rpm", "Trittfrequenz"],
  ["RPE", "RPE"], ["HR_drift_max_pct", "Maximale Pulsdrift (%)"],
];

async function loadActuals(getJson) {
  const result = [];
  let offset = 0;
  try {
    while (true) {
      const page = await getJson(`/actuals?limit=100&offset=${offset}`);
      if (!Array.isArray(page?.items) || !page.pagination) throw new Error("Ungültige Trainingsdaten");
      result.push(...page.items);
      if (!page.pagination.hasMore) return result;
      if (!Number.isInteger(page.pagination.nextOffset) || page.pagination.nextOffset <= offset) {
        throw new Error("Ungültige Seitennummer der Trainingsdaten");
      }
      offset = page.pagination.nextOffset;
    }
  } catch (error) {
    if (error?.code !== "SESSION_V2_UPGRADE_REQUIRED") throw error;
    return loadTimelineRange(getJson, "actual");
  }
}

function isDone(entries, date) {
  return entries.some((entry) => entryDate(entry) === date &&
    (entryData(entry).gym?.done || entryData(entry).ride?.done ||
      (entryData(entry).version === "DAILY_ACTUALS v2" && entryData(entry).sessions.length > 0)));
}

export default function DailyPlanEditor({ date, getJson, putJson, postJson, deleteJson, onDirtyChange, onBusyChange, onClose, onChanged }) {
  const [state, setState] = useState(null);
  const [plan, setPlan] = useState(null);
  const [destination, setDestination] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState("");
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const busyRef = useRef(false);
  const targetOperations = useRef([]);
  const dirty = !!state && !!plan && JSON.stringify(plan) !== state.baseline;

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  useEffect(() => {
    let active = true;
    targetOperations.current = [];
    Promise.all([
      getJson(`/daily-plans/${encodeURIComponent(date)}`),
      getTrainingDashboard(getJson, date),
      loadActuals(getJson),
    ]).then(([saved, dashboard, actuals]) => {
      if (!active) return;
      if (!Number.isSafeInteger(saved.revision) || saved.revision < 0 ||
          (saved.plan && (saved.plan.version !== "DAY_PLAN v1" || saved.plan.date !== date))) {
        throw new Error("Ungültiger Tagesplan vom Server");
      }
      if (isDone(actuals, date)) throw new Error("Für diesen Tag ist bereits Training erfasst.");
      const initial = saved.plan || newDayPlan(date, dashboard);
      setPlan(initial);
      setState({ revision: saved.revision, exists: !!saved.plan, baseline: JSON.stringify(initial), dashboard, actuals });
    }).catch((e) => { if (active) setError(`Plan konnte nicht geladen werden: ${e.message}`); });
    return () => { active = false; };
  }, [date, getJson]);

  const suggestions = useMemo(() => [...new Set((state?.actuals || [])
    .flatMap((entry) => entryData(entry).gym?.sets || [])
    .map((set) => set.exercise).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de")), [state]);

  const update = (fn) => {
    const next = fn(structuredClone(plan));
    setPlan(next);
    setNotice("");
    onDirtyChange(JSON.stringify(next) !== state.baseline);
  };
  const recordTargetOperation = (operation) => {
    if (!state.exists) return;
    if (conflict === "save") setConflict("save-targets");
    const last = targetOperations.current.at(-1);
    if (operation.op === "update" && last?.op === "update" && last.index === operation.index) {
      Object.assign(last.changes, operation.changes);
    } else targetOperations.current.push(operation);
  };
  const updateTarget = (index, key, value) => {
    recordTargetOperation({ op: "update", index, changes: { [key]: value } });
    update((next) => {
      next.gym.targets[index][key] = value;
      return next;
    });
  };
  const changeTargets = (fn, operation) => {
    recordTargetOperation(operation);
    update((next) => { fn(next.gym.targets); return next; });
  };

  async function execute(fn, action) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange(true);
    setError("");
    try { await fn(); }
    catch (e) {
      if (e.code === "PLAN_UNKNOWN_FIELDS") {
        setConflict("");
        setError("Der Plan enthält historische Zusatzdaten, die bei dieser Änderung verloren gehen könnten. Die Eingaben bleiben erhalten; die Änderung wurde nicht gespeichert.");
      } else if (e.code === "PLAN_REVISION_CONFLICT") {
        setConflict(action === "save" && targetOperations.current.length ? "save-targets" : action);
      }
      else {
        setConflict("");
        setError(`Aktion fehlgeschlagen: ${e.message}`);
      }
    } finally { busyRef.current = false; setBusy(false); onBusyChange(false); }
  }

  function save(overwrite = false) {
    execute(async () => {
      let revision = state.revision;
      let exists = state.exists;
      if (overwrite) {
        if (targetOperations.current.length) throw new Error("Übungsänderungen müssen nach einem Konflikt neu eingegeben werden.");
        const latest = await getJson(`/daily-plans/${encodeURIComponent(date)}`);
        revision = latest.revision;
        exists = !!latest.plan;
      }
      const payload = { ...plan, status: exists ? "updated" : "planned" };
      const body = targetOperations.current.length
        ? { plan: payload, targetOperations: targetOperations.current } : payload;
      const saved = await putJson(`/daily-plans/${encodeURIComponent(date)}`, body, { "If-Match": String(revision) });
      targetOperations.current = [];
      setPlan(saved.plan);
      setState((old) => ({ ...old, revision: saved.revision, exists: true, baseline: JSON.stringify(saved.plan) }));
      setConflict("");
      setNotice("Plan gespeichert.");
      onDirtyChange(false);
      onChanged(date);
    }, "save");
  }

  function reload() {
    execute(async () => {
      if (!window.confirm("Deine Eingaben werden verworfen und der aktuelle Stand wird geladen. Fortfahren?")) return;
      const saved = await getJson(`/daily-plans/${encodeURIComponent(date)}`);
      const next = saved.plan || newDayPlan(date, state.dashboard);
      targetOperations.current = [];
      setPlan(next);
      setState((old) => ({ ...old, revision: saved.revision, exists: !!saved.plan, baseline: JSON.stringify(next) }));
      setConflict("");
      onDirtyChange(false);
    }, "reload");
  }

  function remove() {
    if (!window.confirm("Tagesplan löschen? Danach gilt wieder die Wochenvorlage.")) return;
    execute(async () => {
      await deleteJson(`/daily-plans/${encodeURIComponent(date)}`, { "If-Match": String(state.revision) });
      onDirtyChange(false);
      onChanged(date);
      onBusyChange(false);
      onClose(true);
    }, "delete");
  }

  function move() {
    if (dirty) { setError("Speichere deine Änderungen vor dem Verschieben."); return; }
    if (!destination || destination === date) { setError("Bitte wähle ein anderes Zieldatum."); return; }
    execute(async () => {
      const [target, scheduled, actuals] = await Promise.all([
        getJson(`/daily-plans/${encodeURIComponent(destination)}`),
        getJson(`/planner/scheduled-workouts?from=${date < destination ? date : destination}&to=${date < destination ? destination : date}`),
        getJson(`/actuals?limit=100&offset=0&from=${destination}&to=${destination}`),
      ]);
      if (!Array.isArray(scheduled?.items) || !Array.isArray(actuals?.items) ||
          !actuals.pagination || actuals.pagination.hasMore ||
          !Number.isSafeInteger(target?.revision) || target.revision < 0) {
        throw new Error("Zieldaten konnten nicht vollständig geprüft werden.");
      }
      if (isDone(actuals.items, destination)) throw new Error("Am Zieldatum ist bereits Training erfasst.");
      const swap = !!target.plan;
      const affected = scheduled.items.some((item) => item.date === date || item.date === destination);
      const warning = affected ? "\nEingeplante Workouts werden nicht mitverschoben." : "";
      const question = swap ? "Am Ziel liegt bereits ein Plan. Beide Tage tauschen?" : "Tagesplan verschieben?";
      if (!window.confirm(question + warning)) return;
      await postJson(`/daily-plans/${encodeURIComponent(date)}/move`, {
        destination, targetRevision: target.revision, swap,
      }, { "If-Match": String(state.revision) });
      onDirtyChange(false);
      onChanged(destination);
      onBusyChange(false);
      onClose(true);
    }, "move");
  }

  return (
    <div className={`page plan-editor${focused ? " is-input-focused" : ""}`}
      onFocus={(event) => {
        if (event.target.matches("input:not([type=checkbox]), textarea")) setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) ||
            !event.relatedTarget?.matches("input:not([type=checkbox]), textarea")) setFocused(false);
      }}>
      <div className="page-head"><h1>Plan · {fmtDayMonth(date)}</h1></div>
      <button type="button" className="text-button" onClick={() => onClose(false)}>Zurück</button>
      {error ? <p className="notice is-error" role="alert">{error}</p> : null}
      {notice ? <p className="notice" role="status">{notice}</p> : null}
      {!plan || !state ? (!error ? <p>Plan wird geladen …</p> : null) : <>
        {conflict ? <div className="notice is-error" role="alert">
          <p>Der Plan wurde zwischenzeitlich geändert. Deine Eingaben sind erhalten.</p>
          <div className="button-row">
            <button type="button" disabled={busy} onClick={reload}>Neuen Stand laden</button>
            {conflict === "save" ? <button type="button" disabled={busy} onClick={() => save(true)}>Bewusst überschreiben</button> : null}
            {conflict === "save-targets" ? <p>Übungsänderungen müssen nach dem Neuladen erneut eingegeben werden.</p> : null}
          </div>
        </div> : null}
        <fieldset className="plan-editor-content" disabled={busy}>
        <section className="block">
          <h2 className="with-shape"><Shapes gym />Gym</h2>
          <label className="plan-toggle"><input type="checkbox" checked={plan.gym.planned}
            onChange={(e) => update((next) => { next.gym.planned = e.target.checked; return next; })} /> Gym planen</label>
          {plan.gym.planned ? <div className="plan-editor-fields">
            <label>Einheit<input value={plan.gym.session_type}
              onChange={(e) => update((next) => { next.gym.session_type = e.target.value; return next; })} /></label>
            {!state.exists ? <button type="button" className="secondary" onClick={() => {
              const targets = lastMatchingTargets(state.actuals, plan.gym.session_type, date);
              if (!targets) { setError("Keine passende frühere Einheit gefunden."); return; }
              if (plan.gym.targets.length && !window.confirm("Aktuelle Übungen ersetzen?")) return;
              update((next) => { next.gym.targets = targets; return next; });
            }}>Letzte gleiche Einheit übernehmen</button> : null}
            <datalist id="plan-exercises">{suggestions.map((value) => <option key={value} value={value} />)}</datalist>
            {plan.gym.targets.map((target, index) => <details className="plan-exercise" key={index}>
              <summary>{target.exercise || `Übung ${index + 1}`}</summary>
              <div className="plan-editor-fields">
                <label>Übung<input list="plan-exercises" value={target.exercise} onChange={(e) => updateTarget(index, "exercise", e.target.value)} /></label>
                <label>Sätze<input value={target.sets} placeholder="3x8-10" onChange={(e) => updateTarget(index, "sets", e.target.value)} /></label>
                <label>Gewicht<input value={target.load} onChange={(e) => updateTarget(index, "load", e.target.value)} /></label>
                <label>RIR<input value={target.RIR} inputMode="decimal" onChange={(e) => updateTarget(index, "RIR", e.target.value)} /></label>
                <label>Tempo<input value={target.tempo} aria-invalid={unreadableTempo(target.tempo) || undefined}
                  aria-describedby={`plan-tempo-hint-${index}`} onChange={(e) => updateTarget(index, "tempo", e.target.value)} /></label>
                <TempoHint value={target.tempo} id={`plan-tempo-hint-${index}`} />
                <div className="button-row">
                  <button type="button" disabled={index === 0} onClick={() => changeTargets((targets) => {
                    [targets[index - 1], targets[index]] = [targets[index], targets[index - 1]];
                  }, { op: "move", index, to: index - 1 })}>Hoch</button>
                  <button type="button" disabled={index === plan.gym.targets.length - 1} onClick={() => changeTargets((targets) => {
                    [targets[index + 1], targets[index]] = [targets[index], targets[index + 1]];
                  }, { op: "move", index, to: index + 1 })}>Runter</button>
                  <button type="button" onClick={() => {
                    const copy = Object.fromEntries(Object.keys(emptyTarget()).map((key) => [key, target[key]]));
                    changeTargets((targets) => targets.splice(index + 1, 0, copy), { op: "insert", index: index + 1, target: copy });
                    if (Object.keys(target).some((key) => !Object.hasOwn(copy, key))) {
                      setNotice("Historische Zusatzdaten wurden nicht auf die Kopie übertragen.");
                    }
                  }}>Duplizieren</button>
                  <button type="button" onClick={() => changeTargets((targets) => targets.splice(index, 1), { op: "remove", index })}>Entfernen</button>
                </div>
              </div>
            </details>)}
            <button type="button" className="secondary" onClick={() => {
              const target = emptyTarget();
              changeTargets((targets) => targets.push(target), { op: "insert", index: plan.gym.targets.length, target });
            }}>Übung hinzufügen</button>
          </div> : null}
        </section>
        <section className="block">
          <h2 className="with-shape"><Shapes ride />Rad</h2>
          <label className="plan-toggle"><input type="checkbox" checked={plan.ride.planned}
            onChange={(e) => update((next) => { next.ride.planned = e.target.checked; return next; })} /> Rad planen</label>
          {plan.ride.planned ? <div className="plan-editor-fields">
            <label>Art<input value={plan.ride.type} onChange={(e) => update((next) => { next.ride.type = e.target.value; return next; })} /></label>
            {rideFields.map(([key, label]) => <label key={key}>{label}
              <input type="number" inputMode="decimal" min="0" placeholder="kein Ziel"
                value={plan.ride.targets[key] || ""}
                onChange={(e) => update((next) => { next.ride.targets[key] = e.target.value === "" ? 0 : Number(e.target.value); return next; })} />
            </label>)}
          </div> : null}
        </section>
        <section className="block plan-editor-fields">
          <h2>Notiz</h2>
          <label>Notiz zum Tag<textarea value={plan.plan_notes} onChange={(e) => update((next) => { next.plan_notes = e.target.value; return next; })} /></label>
        </section>
        {state.exists ? <section className="block plan-editor-fields">
          <h2>Tag verschieben</h2>
          <label>Zieldatum<input type="date" value={destination} onChange={(e) => setDestination(e.target.value)} /></label>
          <button type="button" className="secondary" disabled={busy} onClick={move}>Verschieben oder tauschen</button>
          <button type="button" className="text-button is-danger" disabled={busy} onClick={remove}>Plan löschen</button>
        </section> : null}
        </fieldset>
        <div className="plan-editor-actions">
          <button type="button" className="primary wide" disabled={busy} onClick={() => save(false)}>
            {busy ? "Bitte warten …" : "Plan speichern"}
          </button>
        </div>
      </>}
    </div>
  );
}

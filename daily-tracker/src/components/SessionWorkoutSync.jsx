import React, { useState } from "react";

export default function SessionWorkoutSync({
  session, date, disabled, getJson, onSync, onDelete, onCancelPrepared, onManualRelease,
}) {
  const [operation, setOperation] = useState(null);
  const [eventId, setEventId] = useState("");
  const [error, setError] = useState("");
  const path = `/v2/sessions/plans/${encodeURIComponent(date)}/sessions/${encodeURIComponent(session.session_id)}/workout-sync`;

  async function inspect() {
    setError("");
    try {
      const result = await getJson(path);
      if (!result || (result.operation !== null && (!result.operation ||
          !["prepared", "inflight", "uncertain", "completed", "failed", "released"].includes(result.operation.state) ||
          typeof result.operation.uid !== "string" || typeof result.operation.date !== "string" ||
          (["prepared", "inflight", "uncertain"].includes(result.operation.state) &&
            (typeof result.operation.operation_id !== "string" || !result.operation.operation_id ||
              typeof result.operation.athlete_id !== "string" || !result.operation.athlete_id))))) {
        throw new Error("Ungültiger Übertragungsstatus.");
      }
      setOperation(result.operation);
    } catch (problem) {
      setError(`Status nicht verfügbar: ${problem.message}`);
    }
  }

  async function cancelPrepared() {
    if (!window.confirm("Vorbereiteten Vorgang abbrechen? Ein Provider-Schreibaufruf wurde noch nicht freigegeben.")) return;
    setError("");
    try {
      const result = await onCancelPrepared(operation.operation_id);
      if (result?.cancelled !== true) throw new Error("Ungültige Abbruchbestätigung.");
      setOperation({ ...operation, state: "failed" });
    } catch (problem) {
      setError(`Abbruch nicht bestätigt: ${problem.message} Status erneut prüfen.`);
    }
  }

  async function releaseManually() {
    const confirmed = window.confirm(
      `Ich habe das Intervals-Konto ${operation.athlete_id} und Ereignis/UID ${operation.uid} geprüft ` +
      "und alle alten Serverprozesse gestoppt. Ich verstehe: Verspätete Provider-Schreibvorgänge " +
      "können dennoch Ereignisse verändern oder Duplikate verursachen. " +
      "Die Sperre ohne Bestätigung des externen Ergebnisses freigeben?",
    );
    if (!confirmed) return;
    setError("");
    try {
      const result = await onManualRelease(operation.operation_id);
      if (result?.released !== true || result.external_outcome !== "unknown") {
        throw new Error("Ungültige Freigabebestätigung.");
      }
      setOperation({ ...operation, state: "released" });
    } catch (problem) {
      setError(`Freigabe nicht bestätigt: ${problem.message} Status erneut prüfen.`);
    }
  }

  async function send(reconcile = false, deleting = false) {
    const id = Number(eventId);
    if (reconcile && (!/^[1-9]\d*$/.test(eventId) || !Number.isSafeInteger(id))) {
      setError("Gültige Intervals-Ereignis-ID angeben.");
      return;
    }
    let athleteId = null;
    if (deleting && !reconcile) {
      try {
        const config = await getJson("/integrations/intervals");
        if (config?.connected !== true || typeof config.athleteId !== "string" || !config.athleteId) {
          throw new Error("Intervals-Konto nicht verfügbar.");
        }
        athleteId = config.athleteId;
      } catch (problem) {
        setError(`Löschen nicht vorbereitet: ${problem.message}`);
        return;
      }
    }
    const message = reconcile
      ? deleting
        ? `Prüfen, ob Intervals-Ereignis ${id} gelöscht wurde, und nur dann die lokale Zuordnung entfernen? ` +
          "Ein verspäteter Provider-Schreibvorgang bleibt möglich."
        : "Die Ereignis-ID bei Intervals prüfen und nur bei vollständiger Übereinstimmung lokal übernehmen? " +
          "Ein verspäteter Provider-Schreibvorgang bleibt möglich."
      : deleting
        ? `Intervals-Ereignis ${session.workout_link.event_id} (UID ${session.workout_link.uid}) im Konto ${athleteId} ` +
          `für ${date} löschen? Das lokale Workout bleibt erhalten.`
        : `Workout ${session.workout_link.workout_id} für ${date} um ${session.start_time || "00:00"} an Intervals übertragen? ` +
        (session.workout_link.event_id
          ? `Ereignis ${session.workout_link.event_id} wird aktualisiert; manuelle Änderungen können überschrieben werden.`
          : "Ein neues externes Ereignis wird angelegt.");
    if (!window.confirm(message)) return;
    setError("");
    try {
      if (deleting) await onDelete(reconcile ? id : null, athleteId);
      else await onSync(reconcile ? id : null);
      setOperation(null);
    } catch (problem) {
      setError(`Übertragung nicht bestätigt: ${problem.message} Status prüfen, bevor du erneut handelst.`);
    }
  }

  return <div>
    <div className="session-button-group">
    <button type="button" className="secondary" disabled={disabled || !session.workout_link} onClick={() => send()}>
      Workout an Intervals übertragen
    </button>
    {session.workout_link?.provider === "intervals" && session.workout_link.uid && session.workout_link.event_id
      ? <button type="button" className="secondary" disabled={disabled} onClick={() => send(false, true)}>
        Intervals-Ereignis löschen
      </button> : null}
    <button type="button" className="secondary" disabled={disabled} onClick={inspect}>Übertragungsstatus prüfen</button>
    </div>
    {operation ? <div>
      <p>Status: {operation.state} · Vorgang: {operation.operation_kind === "delete" ? "Löschen" : "Übertragen"} · UID {operation.uid} · Datum {operation.date}
        {operation.event_id ? ` · Ereignis ${operation.event_id}` : ""}
        {operation.athlete_id ? ` · Konto ${operation.athlete_id}` : ""}</p>
      {["prepared", "inflight", "uncertain"].includes(operation.state)
        ? <p>Kein erneuter Upload, bis der Ausgang geklärt ist. Ein laufender Vorgang kann nicht abgeglichen werden.</p> : null}
      {operation.state === "prepared" ? <button type="button" className="secondary" disabled={disabled} onClick={cancelPrepared}>
        Vorbereitung abbrechen
      </button> : null}
      {["inflight", "uncertain"].includes(operation.state) ? <>
        <p>Manuelle Freigabe bestätigt keinen Providerzustand. Verspätete Schreibvorgänge können noch wirksam werden.</p>
        <button type="button" className="secondary" disabled={disabled} onClick={releaseManually}>Nach Prüfung manuell freigeben</button>
      </> : null}
      {operation.state === "released" ? <p>Manuell freigegeben; der externe Ausgang bleibt unbekannt.</p> : null}
      {operation.state === "uncertain" ? <>
        <label>Intervals-Ereignis-ID für Abgleich
          <input inputMode="numeric" value={eventId} onChange={(event) => setEventId(event.target.value)} />
        </label>
        <button type="button" className="secondary" disabled={disabled} onClick={() => send(true, operation.operation_kind === "delete")}>
          Ereignis abgleichen
        </button>
        <p>{operation.operation_kind === "delete"
          ? "Der Abgleich ist nur möglich, wenn Intervals das Ereignis als nicht vorhanden meldet."
          : "Der Abgleich ist nur möglich, wenn Intervals Identität, Datum und Workout-Inhalt bestätigt."}</p>
      </> : null}
    </div> : null}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}

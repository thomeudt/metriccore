import React, { useState } from "react";

export default function SessionWorkoutLink({ session, disabled, onChange, onDraftChange }) {
  const [workoutId, setWorkoutId] = useState(session.workout_link?.workout_id ?? "");
  const [uid, setUid] = useState(session.workout_link?.uid ?? "");
  const [eventId, setEventId] = useState(session.workout_link?.event_id?.toString() ?? "");
  const [error, setError] = useState("");

  function update(workout, eventUid, event) {
    setWorkoutId(workout);
    setUid(eventUid);
    setEventId(event);
    onDraftChange(workout !== (session.workout_link?.workout_id ?? "") ||
      eventUid !== (session.workout_link?.uid ?? "") ||
      event !== (session.workout_link?.event_id?.toString() ?? ""));
  }

  function apply() {
    const id = workoutId.trim();
    const eventUid = uid.trim();
    const eventNumber = Number(eventId);
    if (!id || ((eventUid || eventId) && (!eventUid || !/^[1-9]\d*$/.test(eventId) ||
      !Number.isSafeInteger(eventNumber)))) {
      setError("Workout-ID angeben; UID und Ereignis-ID nur gemeinsam angeben.");
      return;
    }
    const link = eventUid ? { workout_id: id, uid: eventUid, provider: "intervals", event_id: eventNumber }
      : { workout_id: id };
    if (!window.confirm("Nur die Referenz in MetricCore ändern? Ein externes Workout wird nicht übertragen oder geändert.")) return;
    setError("");
    onChange(link);
  }

  function remove() {
    if (!window.confirm("Nur die Referenz in MetricCore entfernen? Das externe Ereignis bleibt unverändert.")) return;
    setError("");
    onChange(null);
  }

  return (
    <details>
      <summary>Workout-Verknüpfung bearbeiten</summary>
      <p>Nur gespeicherte, eigene Workouts und lokale Ereigniszuordnungen können verknüpft werden.</p>
      <label>Workout-ID <input value={workoutId} disabled={disabled}
        onChange={(event) => update(event.target.value, uid, eventId)} /></label>
      <label>Intervals-UID (optional) <input value={uid} disabled={disabled}
        onChange={(event) => update(workoutId, event.target.value, eventId)} /></label>
      <label>Intervals-Ereignis-ID (optional) <input inputMode="numeric" value={eventId} disabled={disabled}
        onChange={(event) => update(workoutId, uid, event.target.value)} /></label>
      {error ? <p className="notice is-error" role="alert">{error}</p> : null}
      <div className="session-button-group">
        <button type="button" className="secondary" disabled={disabled} onClick={apply}>Referenz speichern</button>
        {session.workout_link ? <button type="button" className="secondary" disabled={disabled} onClick={remove}>Referenz entfernen</button> : null}
      </div>
    </details>
  );
}

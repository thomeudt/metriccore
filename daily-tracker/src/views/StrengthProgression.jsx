import React, { useEffect, useState } from "react";
import { loadTimelineRange } from "../helpers/sessionTimeline.js";
import { strengthProgression } from "../helpers/strengthProgression.js";

export default function StrengthProgression({ getJson, date }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let active = true;
    const registry = getJson("/exercises").then((value) => {
      if (!Array.isArray(value?.personal) || value.personal.some((item) =>
        !item || typeof item.id !== "string" || !item.id ||
        !["exercise_id", "variant_id"].every((key) => Object.hasOwn(item, key) &&
          (item[key] === null || (typeof item[key] === "string" && item[key])))) ||
        new Set(value.personal.map((item) => item.id)).size !== value.personal.length) {
        throw new Error("Ungültige Übungsbibliothek.");
      }
      return { personal: value.personal };
    }).catch(() => ({ personal: [], unavailable: true }));
    const occurrences = getJson("/training/strength-progression/mappings").then((value) => {
      if (value?.available !== true || !Number.isSafeInteger(value.omitted) || value.omitted < 0 ||
        !Array.isArray(value.mappings) || value.mappings.some((item) =>
        !item || typeof item.legacy_id !== "string" || !item.legacy_id || typeof item.revision !== "string" ||
        !item.revision || typeof item.location !== "string" || !/^\/gym\/sets\/(?:0|[1-9]\d*)\/exercise$/.test(item.location) ||
        typeof item.personal_exercise_id !== "string" || !item.personal_exercise_id ||
        !["exercise_id", "variant_id"].every((key) => Object.hasOwn(item, key) &&
          (item[key] === null || (typeof item[key] === "string" && item[key])))) ||
        new Set(value.mappings.map((item) => JSON.stringify([item.legacy_id, item.revision, item.location]))).size !== value.mappings.length) {
        throw new Error("Ungültige Übungszuordnungen.");
      }
      return { mappings: value.mappings, omitted: value.omitted };
    }).catch(() => ({ mappings: [], unavailable: true }));
    Promise.all([loadTimelineRange(getJson, "actual", null, date), registry, occurrences]).then(
      ([items, registryData, occurrenceData]) => { if (active) setResult({ getJson, date,
        data: strengthProgression(items, registryData.personal, occurrenceData.mappings),
        mappingUnavailable: registryData.unavailable || occurrenceData.unavailable, omittedMappings: occurrenceData.omitted || 0 }); },
      (error) => { if (active) setResult({ getJson, date, error: String(error?.message || error) }); },
    );
    return () => { active = false; };
  }, [getJson, date]);
  const current = result?.getJson === getJson && result.date === date ? result : null;
  return <section className="block">
    <h2>Kraftverlauf</h2>
    {!current ? <p>Verlauf wird geladen …</p> : current.error
      ? <p className="notice is-error" role="alert">Kraftverlauf nicht geladen: {current.error}</p>
      : <>
        <p className="quiet">Gesamter erfasster Zeitraum bis {date}. Zusammengeführt werden exakt gleiche Namen
          oder ausdrücklich erfasste, bestätigte persönliche Übungen. Satzart, Einheit und Lastkonvention beachten.</p>
        {current.mappingUnavailable ? <p className="notice">Persönliche Übungszuordnungen nicht geladen;
          unterschiedliche Namen können getrennt bleiben. Der Verlauf kann unvollständig sein.</p> : null}
        {current.omittedMappings ? <p className="notice">{current.omittedMappings} veraltete oder nicht unterstützte
          Registry-Zuordnungen nicht berücksichtigt; der Verlauf kann unvollständig sein.</p> : null}
        {Object.values(current.data.incomplete).some(Boolean) ? <p className="notice">
          Verlauf unvollständig: {current.data.incomplete.ambiguousDays} mehrdeutige Tage (ausgelassen),
          {" "}{current.data.incomplete.unclassified} nicht klassifizierte Einheiten,
          {" "}{current.data.incomplete.uncertainDays} Tage mit unklarem oder widersprüchlichem Gym-Status,
          {" "}{current.data.incomplete.missingSets} Einheiten ohne Satzdaten,
          {" "}{current.data.incomplete.missingIdentity} Sätze ohne Übungsnamen,
          {" "}{current.data.incomplete.missingMeasurements} Sätze mit unvollständigen oder unklaren Messwerten,
          {" "}{current.data.incomplete.conflictingNames} Namen mit widersprüchlichen IDs (getrennt angezeigt),
          {" "}{current.data.incomplete.unverifiedMappings} ungeprüfte oder widersprüchliche persönliche Zuordnungen.
        </p> : null}
        {!current.data.exercises.length ? <p className="quiet">Keine zugeordneten Sätze vorhanden.</p> : null}
        {current.data.exercises.map((exercise) => <details key={exercise.key}>
          <summary>{exercise.name}{exercise.conflicting ? ` · Getrennt ${exercise.separationIndex} (${
            exercise.identity.map((value, index) => value && `${["Persönlich", "Übung", "Variante"][index]}: ${value}`)
              .filter(Boolean).join(" · ") || "Identität ungeklärt"})` : ""}</summary>
          <ul>{exercise.points.map((point, index) => <li key={index}>
            {point.date} · {point.source === "legacy" ? "v1" : "v2"}
            {point.sessionId ? ` · ${point.sessionId}` : ""}
            {point.uncertainStatus ? " · Gym-Status unklar" : ""}
            {exercise.names.length > 1 ? ` · ${point.name}` : ""}
            {" · "}{point.reps ?? "?"} Wdh. · {point.load ?? "?"} {point.unit ?? "Einheit unbekannt"}
            {point.type ? ` · ${point.type}` : ""}
            {point.convention ? ` · ${point.convention}` : ""}
            {point.label ? ` · ${point.label}` : ""}
          </li>)}</ul>
        </details>)}
      </>}
  </section>;
}

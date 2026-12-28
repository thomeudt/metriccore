import React, { useEffect, useId, useMemo, useState } from "react";
import { MUSCLE_LABELS } from "../movement/muscleLabels.js";

const equipmentLabels = {
  barbell: "Langhantel", dumbbell: "Kurzhantel", kettlebell: "Kettlebell",
  machine: "Maschine", cable: "Kabelzug", bodyweight: "Körpergewicht", band: "Band",
};

function matches(entry, query) {
  const search = query.trim().toLocaleLowerCase("de");
  return !search || entry.names.some((name) => name.toLocaleLowerCase("de").includes(search));
}

export default function ExercisePicker({ history, getJson, postJson, putJson, onAdd, onCatalog, onDraftChange, onBusyChange, disabled = false }) {
  const instance = useId();
  const [query, setQuery] = useState("");
  const [registry, setRegistry] = useState(null);
  const [selected, setSelected] = useState(null);
  const [personalName, setPersonalName] = useState("");
  const [settings, setSettings] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!getJson) return undefined;
    let active = true;
    getJson("/exercises").then((value) => {
      if (!active) return;
      if (!Array.isArray(value?.catalog?.exercises) || !Array.isArray(value?.personal)) {
        setError("Übungsbibliothek: Ungültige Serverantwort.");
        return;
      }
      setRegistry(value);
      onCatalog?.(value.catalog);
    }, (failure) => {
      if (active) setError(`Übungsbibliothek: ${failure.message}`);
    });
    return () => { active = false; };
  }, [getJson, onCatalog]);

  const choices = useMemo(() => {
    if (!registry) return [];
    const definitions = registry.catalog.exercises;
    const personal = registry.personal.filter((item) => item.name).map((item) => ({
      key: `personal:${item.id}`, label: item.name, names: [item.name],
      personal: item, definition: definitions.find((definition) => definition.id === item.exercise_id),
      refs: { personal_exercise_id: item.id, exercise_id: item.exercise_id, variant_id: item.variant_id },
    }));
    const shared = definitions.flatMap((definition) => [definition, ...(definition.variants ?? [])].map((item) => ({
      key: `shared:${definition.id}:${item === definition ? "" : item.id}`,
      label: item.name.de, names: [item.name.de, item.name.en, ...item.aliases], definition,
      refs: { exercise_id: definition.id, variant_id: item === definition ? null : item.id },
    })));
    return [...personal, ...shared].filter((entry) => matches(entry, query)).slice(0, 12);
  }, [registry, query]);

  const recent = useMemo(() => {
    const names = new Set();
    for (const entry of history || []) {
      for (const set of entry?.data?.gym?.sets || []) {
        if (typeof set?.exercise === "string" && set.exercise.trim()) names.add(set.exercise);
      }
    }
    return [...names];
  }, [history]);

  function choose(entry) {
    setSelected(entry);
    setQuery(entry.label);
    setPersonalName(entry.label);
    setSettings(entry.personal?.equipment_settings ?? "");
    setNotes(entry.personal?.notes ?? "");
    setError("");
    onDraftChange?.(true);
  }

  function add(event) {
    event.preventDefault();
    const name = query.trim();
    if (!name || disabled) return;
    if (onAdd({ exercise: name, ...(selected?.refs ?? {}) }) === false) return;
    setQuery("");
    setSelected(null);
    setPersonalName("");
    setSettings("");
    setNotes("");
    onDraftChange?.(false);
  }

  async function savePersonal() {
    if (!personalName.trim() || !postJson || !putJson) return;
    setSaving(true);
    onBusyChange?.(true);
    setError("");
    try {
      const payload = {
        name: personalName.trim(), exercise_id: selected?.refs.exercise_id ?? null,
        variant_id: selected?.refs.variant_id ?? null, equipment_settings: settings, notes,
      };
      const result = selected?.personal
        ? await putJson(`/exercises/personal/${encodeURIComponent(selected.personal.id)}`, { ...payload, revision: selected.personal.revision })
        : await postJson("/exercises/personal", payload);
      const item = result.exercise;
      setRegistry((current) => ({ ...current, personal: [...current.personal.filter((entry) => entry.id !== item.id), item] }));
      choose({ key: `personal:${item.id}`, label: item.name, names: [item.name], personal: item,
        definition: selected?.definition, refs: { personal_exercise_id: item.id, exercise_id: item.exercise_id, variant_id: item.variant_id } });
    } catch (failure) {
      setError(`Übung nicht gespeichert: ${failure.message}`);
    } finally {
      setSaving(false);
      onBusyChange?.(false);
    }
  }

  return (
    <div className="add-exercise">
      <label htmlFor={`${instance}-new-exercise`}>Weitere Übung</label>
      <div>
        <input id={`${instance}-new-exercise`} type="text" list={`${instance}-known-exercises`} value={query}
          onChange={(event) => { setQuery(event.target.value); setPersonalName(event.target.value); setSelected(null); setSettings(""); setNotes("");
            onDraftChange?.(!!event.target.value); }}
          onKeyDown={(event) => { if (event.key === "Enter") add(event); }} />
        <button type="button" className="secondary" onClick={add} disabled={disabled || !query.trim()}>Hinzufügen</button>
      </div>
      <datalist id={`${instance}-known-exercises`}>{recent.map((name) => <option key={name} value={name} />)}</datalist>
      {error && <p className="notice is-error" role="alert">{error}</p>}
      {registry && query.trim() && !selected && choices.length > 0 && (
        <ul className="exercise-results" aria-label="Übungen">
          {choices.map((entry) => <li key={entry.key}>
            <button type="button" className="exercise-option" onClick={() => choose(entry)}>
              <span>{entry.label}</span><small>{entry.personal ? "Persönlich" : entry.names[1]}</small>
            </button>
          </li>)}
        </ul>
      )}
      {selected?.definition && <details className="more">
        <summary>Übungsdetails</summary>
        <p>{selected.definition.description}</p>
        <p>{selected.definition.primary_muscles.map((key) => MUSCLE_LABELS[key] ?? key).join(", ")} · {selected.definition.equipment.map((key) => equipmentLabels[key] ?? key).join(", ")}</p>
        {selected.refs.variant_id && <p>{selected.definition.variants?.find((item) => item.id === selected.refs.variant_id)?.mechanical_difference}</p>}
      </details>}
      {registry && query.trim() && <details className="more">
        <summary>{selected?.personal ? "Persönliche Einstellungen" : "Als persönliche Übung speichern"}</summary>
        <label htmlFor={`${instance}-personal-exercise-name`}>Persönlicher Name</label>
        <input id={`${instance}-personal-exercise-name`} value={personalName} onChange={(event) => {
          setPersonalName(event.target.value); onDraftChange?.(true);
        }} />
        <label htmlFor={`${instance}-exercise-equipment`}>Geräteeinstellungen</label>
        <input id={`${instance}-exercise-equipment`} value={settings} onChange={(event) => {
          setSettings(event.target.value); onDraftChange?.(true);
        }} />
        <label htmlFor={`${instance}-exercise-notes`}>Notizen</label>
        <textarea id={`${instance}-exercise-notes`} value={notes} onChange={(event) => {
          setNotes(event.target.value); onDraftChange?.(true);
        }} rows="2" />
        <button type="button" className="secondary" disabled={saving || !personalName.trim()} onClick={savePersonal}>Speichern</button>
      </details>}
    </div>
  );
}

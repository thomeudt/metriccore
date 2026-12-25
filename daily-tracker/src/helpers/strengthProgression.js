const strengthSports = new Set(["strength", "gym", "kraft"]);
const rideSports = new Set(["ride", "cycling", "bike", "rad"]);

function measurement(value, legacy) {
  if (legacy && typeof value === "string" && value.trim()) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function strengthProgression(items, personalExercises = [], mappings = []) {
  const groups = new Map();
  const personal = new Map(personalExercises.map((item) => [item.id, item]));
  const mapped = new Map(mappings.map((mapping) =>
    [JSON.stringify([mapping.legacy_id, mapping.revision, mapping.location]), mapping]));
  const dates = new Map();
  for (const item of items) dates.set(item.date, (dates.get(item.date) || 0) + 1);
  const incomplete = { ambiguousDays: [...dates.values()].filter((count) => count > 1).length,
    unclassified: 0, uncertainDays: 0, missingSets: 0, missingIdentity: 0, missingMeasurements: 0,
    conflictingNames: 0, unverifiedMappings: 0 };
  for (const item of items) {
    if (dates.get(item.date) > 1) continue;
    let sessions;
    if (item.source === "v2") {
      sessions = [];
      for (const session of item.data.sessions) {
        const sport = session.sport.trim().toLowerCase();
        if (strengthSports.has(sport)) sessions.push(session);
        else if (!rideSports.has(sport)) incomplete.unclassified++;
      }
    } else {
      const gym = item.data.gym;
      const hasSets = Array.isArray(gym?.sets) && gym.sets.length > 0;
      if ((gym?.done !== true && gym?.done !== false) || (gym?.done === false && hasSets)) incomplete.uncertainDays++;
      sessions = gym?.done === true || hasSets ? [gym] : [];
    }
    for (const session of sessions) {
      if (!Array.isArray(session.sets) || !session.sets.length) {
        incomplete.missingSets++;
        continue;
      }
      for (const [index, rawSet] of session.sets.entries()) {
        const legacy = item.source === "legacy";
        const mapping = legacy ? mapped.get(JSON.stringify([String(item.legacy_id), item.revision, `/gym/sets/${index}/exercise`])) : null;
        const keys = ["personal_exercise_id", "exercise_id", "variant_id"];
        const conflicts = mapping && keys.some((key) => rawSet?.[key] != null && rawSet[key] !== mapping[key]);
        const set = mapping && !conflicts ? { ...rawSet, ...Object.fromEntries(keys.map((key) => [key, mapping[key]])) } : rawSet;
        if (conflicts) incomplete.unverifiedMappings++;
        const name = legacy ? set?.exercise : set?.recorded_name;
        if (typeof name !== "string" || !name.trim()) {
          incomplete.missingIdentity++;
          continue;
        }
        const reps = measurement(set.reps, legacy);
        const load = measurement(legacy ? set.load : set.load?.value, legacy);
        const unit = legacy ? "kg" : typeof set.load?.unit === "string" && set.load.unit.trim() ? set.load.unit : null;
        if (reps === null || reps === 0 || load === null || (legacy && load === 0) || !unit) incomplete.missingMeasurements++;
        const group = groups.get(name) || { name, points: [], refs: {}, mappingKeys: new Set(), unverified: false, mappingConflict: false };
        if (conflicts) {
          group.unverified = true;
          group.mappingConflict = true;
        }
        for (const key of ["personal_exercise_id", "exercise_id", "variant_id"]) {
          if (typeof set[key] === "string" && set[key]) {
            (group.refs[key] ||= new Set()).add(set[key]);
          }
        }
        if (set.personal_exercise_id) {
          const registered = personal.get(set.personal_exercise_id);
          if (registered && (registered.exercise_id ?? null) === (set.exercise_id ?? null) &&
              (registered.variant_id ?? null) === (set.variant_id ?? null)) {
            group.mappingKeys.add(JSON.stringify([set.personal_exercise_id, set.exercise_id ?? null, set.variant_id ?? null]));
          } else {
            group.unverified = true;
            incomplete.unverifiedMappings++;
          }
        }
        const identity = keys.map((key) => typeof set[key] === "string" && set[key] ? set[key] : null);
        group.points.push({ name, date: item.date, source: item.source, sessionId: session.session_id ?? null,
          identity, mappingConflict: !!conflicts, uncertainStatus: legacy && session.done !== true,
          reps, load, unit, convention: legacy ? set.load_convention ?? null : set.load?.convention ?? null,
          label: legacy ? set.load_label ?? null : set.load?.label ?? null, type: legacy ? null : set.type ?? null });
        groups.set(name, group);
      }
    }
  }
  const merged = new Map();
  for (const group of groups.values()) {
    if (group.mappingConflict || Object.values(group.refs).some((values) => values.size > 1)) {
      incomplete.conflictingNames++;
      const partitions = new Map();
      group.points.forEach((point, index) => {
        const key = point.mappingConflict || point.identity.every((value) => value === null)
          ? JSON.stringify(["uncertain", index]) : JSON.stringify(["identity", point.identity]);
        const partition = partitions.get(key) || { identity: point.identity, points: [] };
        partition.points.push(point);
        partitions.set(key, partition);
      });
      let separationIndex = 0;
      for (const [partitionKey, partition] of partitions) {
        merged.set(JSON.stringify(["conflict", group.name, partitionKey]), {
          names: [group.name], points: partition.points, conflicting: true,
          identity: partition.identity, separationIndex: ++separationIndex,
        });
      }
      continue;
    }
    const mappingKey = !group.unverified && group.mappingKeys.size === 1 ? [...group.mappingKeys][0] : null;
    const tuple = mappingKey ? JSON.parse(mappingKey) : null;
    const compatible = tuple && ["personal_exercise_id", "exercise_id", "variant_id"].every((key, index) =>
      !group.refs[key] || [...group.refs[key]].every((value) => value === tuple[index]));
    const key = compatible ? `mapped:${mappingKey}` : `name:${group.name}`;
    const exercise = merged.get(key) || { names: [], points: [] };
    exercise.names.push(group.name);
    exercise.points.push(...group.points);
    merged.set(key, exercise);
  }
  const exercises = [...merged.entries()].map(([key, { names, points, conflicting, identity, separationIndex }]) => ({
    key, conflicting: !!conflicting, identity, separationIndex,
    name: names.sort((a, b) => a.localeCompare(b)).join(" / "), names,
    points: points.sort((a, b) => a.date.localeCompare(b.date)),
  }));
  exercises.sort((a, b) => a.name.localeCompare(b.name));
  return { exercises, incomplete };
}

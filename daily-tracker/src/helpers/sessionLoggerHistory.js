function identity(set) {
  if (typeof set?.personal_exercise_id !== "string" || !set.personal_exercise_id) return null;
  return JSON.stringify([set.personal_exercise_id, set.exercise_id ?? null, set.variant_id ?? null]);
}

export function loggerCompatible(set) {
  const load = set.load;
  return typeof set.recorded_name === "string" && set.recorded_name.trim() &&
    (load == null || ((load.unit == null && load.value == null) ||
      (typeof load.unit === "string" && load.unit.toLowerCase() === "kg")));
}

export function loggerHistory(items, beforeDate) {
  const entries = [];
  const seen = new Set();
  const ambiguous = new Set();
  const incompatible = new Set();
  for (const item of items) {
    if (item.date >= beforeDate) continue;
    const sessions = item.source === "v2" ? item.data.sessions : [item.data.gym];
    for (const session of sessions) {
      if (!Array.isArray(session?.sets)) continue;
      for (const key of new Set(session.sets.map(identity).filter(Boolean))) {
        const dated = `${item.date}:${key}`;
        if (seen.has(dated)) ambiguous.add(key);
        seen.add(dated);
      }
      const sets = session.sets.flatMap((set) => {
        if (!identity(set)) return [];
        if (item.source === "legacy") return [set];
        if (set.load != null && set.load.value != null &&
            (typeof set.load.unit !== "string" || set.load.unit.toLowerCase() !== "kg")) {
          incompatible.add(identity(set));
          return [];
        }
        return [{
          exercise: set.recorded_name, personal_exercise_id: set.personal_exercise_id,
          exercise_id: set.exercise_id, variant_id: set.variant_id,
          reps: set.reps, load: set.load?.value, RIR: set.rir,
          load_convention: set.load?.convention, load_label: set.load?.label,
        }];
      });
      entries.push({ date: item.date, data: { date: item.date, gym: { sets } } });
    }
  }
  for (const entry of entries) {
    entry.data.gym.sets = entry.data.gym.sets.filter((set) =>
      !ambiguous.has(identity(set)) && !incompatible.has(identity(set)));
  }
  return { entries, ambiguous: ambiguous.size > 0, incompatible: incompatible.size > 0 };
}

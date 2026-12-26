import { sameExercise } from "./sessions.js";

function hasIdentity(exercise) {
  return Boolean(exercise?.personal_exercise_id || exercise?.exercise_id || exercise?.variant_id);
}

function sameIdentity(first, second) {
  return Boolean(first?.personal_exercise_id || first?.exercise_id) &&
    Boolean(second?.personal_exercise_id || second?.exercise_id) && sameExercise(first, second);
}

export function sessionPlanSuggestions(sets, plannedSession) {
  const exercises = Array.isArray(plannedSession?.exercises) ? plannedSession.exercises : [];
  return sets.map((set, index) => {
    const nameMatch = !hasIdentity(set) && typeof set.recorded_name === "string" && set.recorded_name !== "" &&
      exercises.filter((exercise) => exercise.recorded_name === set.recorded_name);
    const byName = nameMatch && nameMatch.length === 1 && !hasIdentity(nameMatch[0]);
    const matches = byName ? nameMatch : exercises.filter((exercise) => sameIdentity(set, exercise));
    if (matches.length !== 1) return null;
    const ordinal = sets.slice(0, index).filter((previous) => byName
      ? !hasIdentity(previous) && previous.recorded_name === set.recorded_name
      : sameIdentity(set, previous)).length;
    let remaining = ordinal;
    for (const prescription of matches[0].sets ?? []) {
      if (!Number.isInteger(prescription.count) || prescription.count < 1) return null;
      if (remaining < prescription.count) {
        if (set.type && prescription.type && set.type !== prescription.type) return null;
        return prescription;
      }
      remaining -= prescription.count;
    }
    return null;
  });
}

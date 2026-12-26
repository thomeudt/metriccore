import { sameExercise } from "./sessions.js";

function hasIdentity(exercise) {
  return Boolean(exercise?.personal_exercise_id || exercise?.exercise_id);
}

function sameIdentity(first, second) {
  return hasIdentity(first) && hasIdentity(second) && sameExercise(first, second);
}

export function sessionPlanSuggestions(sets, plannedSession) {
  const exercises = Array.isArray(plannedSession?.exercises) ? plannedSession.exercises : [];
  return sets.map((set, index) => {
    const matches = exercises.filter((exercise) => sameIdentity(set, exercise));
    if (matches.length !== 1) return null;
    const ordinal = sets.slice(0, index).filter((previous) => sameIdentity(set, previous)).length;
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

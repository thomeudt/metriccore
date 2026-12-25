import movementIndex from "./exercise-index.json";

export const exerciseIndex = movementIndex;

export function normalizeExerciseName(value) {
  return String(value ?? "")
    .replace(/[äÄ]/g, "ae")
    .replace(/[öÖ]/g, "oe")
    .replace(/[üÜ]/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[-–—_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*(?:\(\s*)?(?:top(?:\s+set)?|back\s*off(?:\s+set)?)(?:\s*\))?$/i, "")
    .trim();
}

export function findExercise({ id, name }, development = import.meta.env.DEV) {
  const visible = exerciseIndex.filter((exercise) => development || exercise.review.status === "approved");
  if (id) return visible.find((exercise) => exercise.id === id) ?? null;
  const normalized = normalizeExerciseName(name);
  if (!normalized) return null;
  const matches = visible.filter((exercise) =>
    [exercise.name, ...exercise.aliases].some((alias) => normalizeExerciseName(alias) === normalized));
  return matches.length === 1 ? matches[0] : null;
}

import { findExercise } from "./exerciseIndex.js";

export function movementFor(set, catalog, development) {
  if (set.personal_exercise_id && !set.exercise_id) return null;
  if (set.variant_id) {
    const definition = catalog?.exercises.find((item) => item.id === set.exercise_id);
    const variant = definition?.variants?.find((item) => item.id === set.variant_id);
    return variant?.visualization_id ? findExercise({ id: variant.visualization_id }, development) : null;
  }
  const definition = catalog?.exercises.find((item) => item.id === set.exercise_id);
  return findExercise({ id: definition?.visualization_id ?? set.exercise_id,
    name: set.recorded_name ?? set.exercise }, development);
}

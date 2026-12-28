// Einheiten einordnen und Saetze zusammenfassen (reine Anzeige-Logik)
import { fmtNum, toNumber } from "./format.js";

const RIDE = /\b(z[1-6]|ride|rad|bike|sweet ?spot|tte|spin|zwift|rouvy|vo2|threshold|schwelle|tempo|interval\w*|endurance)\b/i;
const GYM = /\b(upper|lower|gym|push|pull|legs?|full ?body|kraft|hypertroph\w*)\b/i;
const REST = /\b(ruhe\w*|rest|off|frei)\b/i;

export function sessionOptions(session) {
  return String(session || "").split(/\s+OR\s+/i).map((s) => s.trim()).filter(Boolean);
}

// "Z2 Easy (Short) OR Upper B" -> { gym: true, ride: true, rest: false }
export function classifySession(template) {
  const options = sessionOptions(template?.session);
  const kinds = { gym: false, ride: false, rest: false };
  for (const option of options.length ? options : [String(template?.type || "").replaceAll("_", " ")]) {
    if (RIDE.test(option)) kinds.ride = true;
    else if (GYM.test(option)) kinds.gym = true;
    else if (REST.test(option)) kinds.rest = true;
  }
  return kinds;
}

export function sessionTitle(template) {
  return sessionOptions(template?.session).join(" oder ");
}

export function entryData(entry) {
  return entry?.data && typeof entry.data === "object" ? entry.data : entry || {};
}

export function entryDate(entry) {
  return entryData(entry).date ?? entry?.date ?? null;
}

export function loggedSets(gym) {
  return Array.isArray(gym?.sets) ? gym.sets.filter((s) => toNumber(s?.reps) > 0) : [];
}

export function setCount(count) {
  return `${count} ${count === 1 ? "Satz" : "Sätze"}`;
}

export function recordedVolume(session) {
  const all = Array.isArray(session?.sets) ? session.sets : [];
  if (all.some((set) => typeof set?.reps !== "number" || !Number.isFinite(set.reps) || set.reps < 0)) return null;
  const sets = all.filter((set) => set.reps > 0);
  if (!sets.length || sets.some((set) => typeof set.load?.value !== "number" ||
      !Number.isFinite(set.load.value) || set.load.value < 0 ||
      typeof set.load.unit !== "string" || set.load.unit.toLowerCase() !== "kg" ||
      typeof set.load.convention !== "string" || !set.load.convention ||
      set.load.convention !== sets[0].load.convention || (set.load.label ?? null) !== (sets[0].load.label ?? null))) return null;
  const total = sets.reduce((sum, set) => sum + set.reps * set.load.value, 0);
  return Number.isFinite(total) ? total : null;
}

export function gymSummary(gym) {
  return [
    setCount(loggedSets(gym).length),
    toNumber(gym.volume_kg) ? `${fmtNum(gym.volume_kg, 0)} kg` : null,
    toNumber(gym.RPE) ? `RPE ${fmtNum(gym.RPE)}` : null,
  ].filter(Boolean).join(", ");
}

export function rideSummary(ride) {
  return [
    toNumber(ride.duration_min) ? `${fmtNum(ride.duration_min, 0)} min` : null,
    toNumber(ride.NP_W) ? `${fmtNum(ride.NP_W, 0)} W NP` : null,
    toNumber(ride.RPE) ? `RPE ${fmtNum(ride.RPE)}` : null,
  ].filter(Boolean).join(", ");
}

// In der Erfassung gilt ein Satz erst mit Wiederholungen und Last als erledigt
export function isSetDone(set, allowMissingLoad = false) {
  return Number(set?.reps) > 0 && (allowMissingLoad || (set.load !== "" && set.load != null));
}

export function sameExercise(first, second) {
  if (first?.personal_exercise_id || second?.personal_exercise_id) {
    return !!first?.personal_exercise_id && first.personal_exercise_id === second?.personal_exercise_id &&
      (first.exercise_id ?? null) === (second?.exercise_id ?? null) &&
      (first.variant_id ?? null) === (second?.variant_id ?? null);
  }
  if (first?.exercise_id || second?.exercise_id) {
    return !!first?.exercise_id && first.exercise_id === second?.exercise_id &&
      (first.variant_id ?? null) === (second?.variant_id ?? null);
  }
  return first?.exercise === second?.exercise;
}

function setLoad(set) {
  const load = toNumber(set.load);
  return load ? ` × ${fmtNum(load)} kg` : "";
}

// Gleiche Uebung hintereinander wird eine Zeile: "3 × 10 × 166,5 kg"
export function groupSets(sets) {
  const groups = [];
  for (const set of sets || []) {
    const last = groups[groups.length - 1];
    if (last && last.exercise === set.exercise && sameExercise(last.sets[0], set)) last.sets.push(set);
    else groups.push({ exercise: set.exercise, sets: [set] });
  }
  return groups.map((g) => ({ ...g, text: describeSets(g.sets) }));
}

export function describeSets(sets) {
  if (!sets?.length) return "";
  const sameLoad = sets.every((s) => setLoad(s) === setLoad(sets[0]));
  const sameReps = sets.every((s) => Number(s.reps) === Number(sets[0].reps));
  if (sameLoad && sameReps) return `${sets.length} × ${sets[0].reps}${setLoad(sets[0])}`;
  if (sameLoad) return `${sets.map((s) => s.reps).join(" / ")}${setLoad(sets[0])}`;
  return sets.map((s) => `${s.reps}${setLoad(s)}`).join(", ");
}

// Letzte protokollierte Saetze derselben Uebung vor einem Datum
export function lastSetsFor(history, exercise, beforeIso, identity = { exercise }) {
  if (identity.exercise_id && !identity.personal_exercise_id) return null;
  let best = null;
  for (const entry of history || []) {
    const date = entryDate(entry);
    if (!date || (beforeIso && date >= beforeIso) || (best && date <= best.date)) continue;
    const sets = loggedSets(entryData(entry).gym).filter((s) => sameExercise(s, identity));
    if (sets.length) best = { date, sets };
  }
  return best;
}

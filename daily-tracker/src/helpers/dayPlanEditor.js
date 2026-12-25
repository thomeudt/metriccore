import { classifySession, entryData, entryDate, loggedSets } from "./sessions.js";

function targetValue(value) {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "number" && Number.isFinite(first) ? first : 0;
}

export function newDayPlan(date, dashboard) {
  const template = dashboard?.training_day?.template || {};
  let kinds = classifySession(template);
  if (!kinds.gym && !kinds.ride && !kinds.rest) kinds = classifySession({ type: template.type });
  const targets = dashboard?.nutrition?.targets || {};
  return {
    version: "DAY_PLAN v1", date, status: "planned",
    gym: { planned: kinds.gym, start_time: "", session_type: kinds.gym ? template.session || "" : "", targets: [] },
    ride: {
      planned: kinds.ride, window: "", type: kinds.ride ? template.session || "" : "",
      targets: { duration_min: 0, NP_W: 0, cadence_rpm: 0, HR_drift_max_pct: 0, RPE: 0 },
    },
    nutrition: {
      pre_gym: { desc: "", examples: [""] },
      lunch_hint: { canteen: "", tips: [""] },
      day_targets: {
        protein_g: targetValue(targets.protein_g), carbs_g: targetValue(targets.carbs_g),
        fat_g: targetValue(targets.fat_g), notes: "",
      },
    },
    supps: { creatine_5g: false, citrulline_malat: false, caffeine: false },
    plan_notes: template.notes || "",
  };
}

export function lastMatchingTargets(entries, session, date) {
  const match = entries
    .filter((entry) => entryDate(entry) < date && entryData(entry).gym?.done &&
      entryData(entry).gym.session_type === session && loggedSets(entryData(entry).gym).length)
    .sort((a, b) => entryDate(b).localeCompare(entryDate(a)))[0];
  if (!match) return null;
  const groups = [];
  for (const set of loggedSets(entryData(match).gym)) {
    const last = groups[groups.length - 1];
    const load = set.load == null ? "" : String(set.load);
    const reps = String(set.reps);
    if (last && last.exercise === set.exercise && last.load === load && last.reps === reps) {
      last.count += 1;
    } else {
      groups.push({ exercise: set.exercise || "", load, reps, count: 1 });
    }
  }
  return groups.map(({ exercise, load, reps, count }) => ({
    exercise, load, sets: `${count}x${reps}`, RIR: "", tempo: "",
  }));
}

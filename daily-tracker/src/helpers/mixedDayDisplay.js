import { fmtNum, toNumber } from "./format.js";
import { classifySession, recordedVolume, sessionTitle, setCount } from "./sessions.js";
import { sportTab } from "./sessionSport.js";

const numeric = (value) => typeof value === "number" && Number.isFinite(value);
const hasReps = (set) => numeric(set?.reps) && set.reps > 0;
const text = (value) => typeof value === "string" && value.trim() ? value : "";

export function sessionShape(session, actual) {
  const sport = sportTab(session?.sport);
  if (!actual) return "outline";
  if (sport === "gym") return session.sets?.length && session.sets.every(hasReps) ? "filled" : "outline";
  if (sport === "ride") {
    const measured = session.measured || {};
    return numeric(session.duration_min) || session.provider_activity ||
      ["NP_W", "distance_km", "avg_HR", "cadence_rpm", "RPE"].some((key) => numeric(measured[key]))
      ? "filled" : "outline";
  }
  return numeric(session.duration_min) ? "filled" : "free";
}

function exerciseRows(session, planned) {
  if (planned) return (session.exercises || []).filter((item) => item.recorded_name).map((item) => ({
    name: item.recorded_name,
    text: (item.sets || []).map((set) => {
      const reps = set.reps?.min === set.reps?.max ? set.reps?.min
        : [set.reps?.min, set.reps?.max].filter(numeric).join("–");
      const count = numeric(set.count) && reps !== "" && reps != null ? `${set.count} × ${reps}` : "";
      const load = numeric(set.load?.value) && set.load?.unit ? `${fmtNum(set.load.value)} ${set.load.unit}` : "";
      return [count, load].filter(Boolean).join(", ");
    }).filter(Boolean).join("; "),
  }));
  const groups = new Map();
  for (const set of session.sets || []) {
    if (!set.recorded_name) continue;
    if (!groups.has(set.recorded_name)) groups.set(set.recorded_name, []);
    groups.get(set.recorded_name).push(set);
  }
  return [...groups].map(([name, sets]) => {
    const logged = sets.filter(hasReps);
    if (!logged.length) return { name, text: "noch keine Sätze eingetragen" };
    const groups = [];
    for (const set of logged) {
      const value = numeric(set.load?.value) ? set.load.value : null;
      const unit = value === null ? null : set.load?.unit || null;
      const previous = groups.at(-1);
      if (previous && previous.value === value && previous.unit === unit) previous.reps.push(set.reps);
      else groups.push({ value, unit, reps: [set.reps] });
    }
    const loadText = (group) => group.value === null ? "" : `${fmtNum(group.value)}${group.unit ? ` ${group.unit}` : ""}`;
    if (groups.length === 1 && groups[0].reps.every((reps) => reps === groups[0].reps[0])) {
      return { name, text: [`${logged.length} × ${fmtNum(logged[0].reps)}`, loadText(groups[0])].filter(Boolean).join(", ") };
    }
    return { name, text: groups.map((group) => [loadText(group), group.reps.map((reps) => fmtNum(reps)).join(", ")]
      .filter(Boolean).join(" × ")).join(" · ") };
  });
}

const defaultTitle = (sport) => sport === "gym" ? "Krafttraining" : sport === "ride" ? "Fahrt" : "Aktivität";

function summaryText({ sport, actual, duration, np, rpe, count, volume, partial }) {
  const number = (value, suffix) => value === null ? "" : `${fmtNum(value)} ${suffix}`;
  if (sport === "gym" && actual) return [
    count && !partial ? setCount(count) : "",
    number(volume, "kg"),
    rpe === null ? "" : `RPE ${fmtNum(rpe)}`,
  ].filter(Boolean).join(", ");
  return [
    number(duration, "min"),
    number(np, actual ? "W NP" : "W"),
    actual && rpe !== null ? `RPE ${fmtNum(rpe)}` : "",
  ].filter(Boolean).join(", ");
}

function v2Session(session, actual, linkedPlan) {
  const sport = sportTab(session.sport);
  const shape = sessionShape(session, actual);
  const exercises = exerciseRows(session, !actual);
  const recorded = (session.sets || []).filter(hasReps).length;
  if (actual && !exercises.length && linkedPlan) {
    exercises.push(...exerciseRows(linkedPlan, true).map(({ name }) => ({ name, text: "noch keine Sätze eingetragen" })));
  }
  return {
    source: "v2", sport, sessionId: session.session_id, shape, actual,
    planSessionId: actual ? linkedPlan?.session_id : session.session_id,
    title: session.objective || linkedPlan?.objective || defaultTitle(sport),
    state: actual ? shape === "filled" ? "Erledigt" : sport === "gym" && recorded
      ? `${recorded} von ${session.sets.length} Sätzen` : shape === "free" ? "" : "Begonnen" : "Geplant",
    summary: actual && shape === "free" ? "Noch nichts eingetragen" : summaryText({
      sport, actual, duration: toNumber(session.duration_min), np: toNumber(actual ? session.measured?.NP_W : session.targets?.NP_W),
      rpe: toNumber(session.measured?.RPE), count: recorded,
      volume: toNumber(session.measured?.volume_kg) ?? recordedVolume(session),
      partial: actual && sport === "gym" && shape !== "filled",
    }),
    exercises,
    action: actual ? shape === "filled" ? "Bearbeiten" : "Weiter eintragen" : "Training starten",
  };
}

function legacySession(item, sport, actual) {
  const data = item.data?.[sport] || {};
  const done = actual && data.done === true;
  const sets = Array.isArray(data.sets) ? data.sets : [];
  const mapped = { sport: sport === "gym" ? "strength" : "cycling",
    sets: sets.map((set) => ({ recorded_name: text(set?.exercise), reps: toNumber(set?.reps),
      rir: toNumber(set?.RIR), load: toNumber(set?.load) !== null ? { value: toNumber(set?.load), unit: "kg" } : null })),
    duration_min: toNumber(data.duration_min) };
  const exercises = actual ? exerciseRows(mapped, false) : sport === "gym" && Array.isArray(data.targets)
    ? data.targets.filter((target) => text(target?.exercise)).map((target) => ({
      name: text(target.exercise), text: [toNumber(target.sets), toNumber(target.load)].filter((value) => value !== null).map((value) => fmtNum(value)).join(", "),
    })) : [];
  const shape = done ? "filled" : sessionShape(mapped, actual);
  return {
    source: "legacy", sport, legacyId: item.legacy_id, actual,
    legacyEntry: actual ? { id: item.legacy_id, date: item.date, data: item.data, revision: item.revision } : null,
    title: text(sport === "gym" ? data.session_type : data.type) || defaultTitle(sport),
    shape, state: actual ? shape === "filled" ? "Erledigt" : "Begonnen" : "Geplant",
    summary: summaryText({ sport, actual, duration: actual ? toNumber(data.duration_min) : toNumber(data.targets?.duration_min),
      np: actual ? toNumber(data.NP_W) : toNumber(data.targets?.NP_W), rpe: toNumber(data.RPE),
      count: mapped.sets.filter(hasReps).length, volume: toNumber(data.volume_kg), partial: false }),
    exercises, action: actual ? shape === "filled" ? "Bearbeiten" : "Weiter eintragen" : "Training starten",
  };
}

export function displaySessions(plans, actuals, template) {
  const planned = plans.flatMap((item) => item.source === "v2"
    ? item.data.sessions.map((session) => ({ item, session }))
    : ["gym", "ride"].filter((sport) => item.data?.[sport]?.planned).map((sport) => ({ item, sport })));
  const matched = new Set();
  const result = actuals.flatMap((item) => item.source === "v2"
    ? item.data.sessions.map((session) => {
      const match = planned.find((p) => p.session && p.session.session_id === session.planned_session_id);
      if (match) matched.add(match);
      return v2Session(session, true, match?.session);
    })
    : ["gym", "ride"].filter((sport) => item.data?.[sport]?.done).map((sport) => {
      const match = planned.find((p) => p.item.source === "legacy" && p.sport === sport);
      if (match) matched.add(match);
      return legacySession(item, sport, true);
    }));
  for (const candidate of planned) {
    if (!matched.has(candidate)) result.push(candidate.session
      ? v2Session(candidate.session, false) : legacySession(candidate.item, candidate.sport, false));
  }
  if (!plans.length && template) {
    const kinds = classifySession(template);
    const title = sessionTitle(template);
    if (kinds.gym || kinds.ride) for (const sport of ["gym", "ride"]) {
      if (kinds[sport] && !result.some((session) => session.sport === sport)) {
        result.push({ source: "template", sport, shape: "outline", title: title || defaultTitle(sport),
          state: "Geplant", summary: "", exercises: [], action: "Training starten" });
      }
    }
  }
  return result;
}

export function legacyRecordedShapes(data) {
  const sessions = data ? displaySessions([], [{ source: "legacy", data }], null) : [];
  return {
    gymDone: sessions.some((session) => session.sport === "gym" && session.shape === "filled"),
    rideDone: sessions.some((session) => session.sport === "ride" && session.shape === "filled"),
  };
}

export function hasMultipleActualDays(items) {
  const dates = new Set();
  return items.some((item) => {
    if (dates.has(item.date)) return true;
    dates.add(item.date);
    return false;
  });
}

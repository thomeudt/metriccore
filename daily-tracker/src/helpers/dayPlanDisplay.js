import { classifySession, entryData, entryDate, sessionTitle } from "./sessions.js";

export function actualsByDate(entries) {
  const result = new Map();
  for (const entry of entries || []) {
    const date = entryDate(entry);
    if (!date) continue;
    const data = entryData(entry);
    const previous = result.get(date) || {};
    result.set(date, {
      ...previous,
      ...data,
      gym: previous.gym?.done ? previous.gym : data.gym || previous.gym,
      ride: previous.ride?.done ? previous.ride : data.ride || previous.ride,
    });
  }
  return result;
}

export function displayDay(template, plan, data, ready) {
  const gymDone = !!data?.gym?.done;
  const rideDone = !!data?.ride?.done;
  const done = gymDone || rideDone;
  const planned = plan ? {
    gym: plan.gym.planned,
    ride: plan.ride.planned,
    rest: !plan.gym.planned && !plan.ride.planned,
  } : ready ? classifySession(template) : { gym: false, ride: false, rest: false };
  const planTitle = plan
    ? [plan.gym.planned && (plan.gym.session_type || "Gym"), plan.ride.planned && (plan.ride.type || "Fahrt")]
      .filter(Boolean).join(" und ") || "Ruhetag"
    : ready ? sessionTitle(template) : "";
  const title = done
    ? [gymDone && (data.gym.session_type || "Gym"), rideDone && (data.ride.type || "Fahrt")].filter(Boolean).join(" und ")
    : planTitle;
  const details = plan ? [
    plan.gym.planned && plan.gym.targets.map((target) => target.exercise).filter(Boolean).join(", "),
    plan.ride.planned && [
      plan.ride.type || "Fahrt",
      plan.ride.targets.duration_min > 0 && `${plan.ride.targets.duration_min} min`,
      plan.ride.targets.NP_W > 0 ? `${plan.ride.targets.NP_W} W` : "kein Ziel",
    ].filter(Boolean).join(" · "),
  ].filter(Boolean) : [];
  return {
    done, gymDone, rideDone, plan: planned, planTitle, title, details,
    gym: done ? gymDone : planned.gym,
    ride: done ? rideDone : planned.ride,
    notes: plan ? plan.plan_notes : ready ? template?.notes || "" : "",
  };
}

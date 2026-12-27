import { classifySession, entryData, entryDate, sessionTitle } from "./sessions.js";
import { fmtNum, toNumber } from "./format.js";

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
  const gym = plan?.gym, ride = plan?.ride;
  const planned = plan ? {
    gym: !!gym?.planned,
    ride: !!ride?.planned,
    rest: !gym?.planned && !ride?.planned,
  } : ready ? classifySession(template) : { gym: false, ride: false, rest: false };
  const planTitle = plan
    ? [gym?.planned && (gym.session_type || "Gym"), ride?.planned && (ride.type || "Fahrt")]
      .filter(Boolean).join(" und ") || "Ruhetag"
    : ready ? sessionTitle(template) : "";
  const title = done
    ? [gymDone && (data.gym.session_type || "Gym"), rideDone && (data.ride.type || "Fahrt")].filter(Boolean).join(" und ")
    : planTitle;
  const details = plan ? [
    gym?.planned && Array.isArray(gym.targets) && gym.targets.map((target) => target?.exercise).filter((value) => typeof value === "string").join(", "),
    ride?.planned && [
      ride.type || "Fahrt",
      toNumber(ride.targets?.duration_min) > 0 && `${fmtNum(ride.targets.duration_min)} min`,
      toNumber(ride.targets?.NP_W) > 0 ? `${fmtNum(ride.targets.NP_W)} W` : "kein Ziel",
    ].filter(Boolean).join(" · "),
  ].filter(Boolean) : [];
  return {
    done, gymDone, rideDone, plan: planned, planTitle, title, details,
    gym: done ? gymDone : planned.gym,
    ride: done ? rideDone : planned.ride,
    notes: plan ? plan.plan_notes : ready ? template?.notes || "" : "",
  };
}

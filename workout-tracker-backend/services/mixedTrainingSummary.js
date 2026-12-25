const { measuredNumber } = require("./mixedActuals");

const cycling = new Set(["ride", "cycling", "bike", "rad"]);
const strength = new Set(["strength", "gym", "kraft"]);
const classifySport = (sport) => {
  const normalized = sport.trim().toLowerCase();
  return cycling.has(normalized) ? "ride" : strength.has(normalized) ? "strength" : "other";
};

function signedNumber(value) {
  if ((typeof value !== "number" && typeof value !== "string") ||
      (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function summarize(rows, start, end) {
  const rides = [];
  let strengthSessions = 0;
  let recordedSets = 0;
  let setsWithUnknownReps = 0;
  let strengthSessionsWithoutSets = 0;
  let unclassifiedSessions = 0;
  let uncertainLegacyDays = 0;
  for (const row of rows.filter((entry) => entry.date >= start && entry.date <= end)) {
    let sessions;
    if (row.source === "v2") {
      sessions = row.data.sessions.map((session) => {
        return {
          kind: classifySport(session.sport),
          duration: session.duration_min, values: session.measured, sets: session.sets,
        };
      });
    } else {
      const { ride, gym } = row.data;
      if ((ride?.done !== true && ride?.done !== false) ||
          (gym?.done !== true && gym?.done !== false)) uncertainLegacyDays += 1;
      sessions = [
        ...(ride?.done === true ? [{ kind: "ride", duration: ride.duration_min, values: ride, legacy: true }] : []),
        ...(gym?.done === true ? [{ kind: "strength", sets: gym.sets, legacy: true }] : []),
      ];
    }
    for (const session of sessions) {
      if (session.kind === "ride") {
        const known = (value) => session.legacy && value === 0 ? null : value;
        const number = (value) => session.legacy || typeof value === "number" ? measuredNumber(value) : null;
        const signed = (value) => session.legacy || typeof value === "number" ? signedNumber(value) : null;
        const hrDrift = session.values?.HR_drift_pct;
        const hfDrift = session.values?.HF_drift_pct;
        const drift = hrDrift != null && hfDrift != null && signed(hrDrift) !== signed(hfDrift)
          ? null : signed(hrDrift ?? hfDrift);
        const rpe = known(number(session.values?.RPE));
        rides.push({
          duration: known(number(session.duration)),
          np: known(number(session.values?.NP_W)),
          drift: known(drift),
          rpe: rpe !== null && rpe <= 10 ? rpe : null,
        });
      } else if (session.kind === "strength") {
        strengthSessions += 1;
        if (!Array.isArray(session.sets)) {
          strengthSessionsWithoutSets += 1;
          continue;
        }
        for (const set of session.sets) {
          const reps = measuredNumber(set?.reps);
          if (reps === null || (session.legacy && reps === 0)) setsWithUnknownReps += 1;
          else if (reps > 0) recordedSets += 1;
        }
      } else {
        unclassifiedSessions += 1;
      }
    }
  }
  const metric = (key) => {
    const values = rides.map((ride) => ride[key]).filter((value) => value !== null);
    return { average: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
      count: values.length };
  };
  const durations = rides.map((ride) => ride.duration).filter((value) => value !== null);
  return {
    range: { start, end }, rides: rides.length,
    known_duration_min: durations.reduce((sum, value) => sum + value, 0),
    duration_count: durations.length,
    np_w: metric("np"), drift_pct: metric("drift"), rpe: metric("rpe"),
    strength_sessions: strengthSessions, recorded_sets: recordedSets, sets_with_unknown_reps: setsWithUnknownReps,
    strength_sessions_without_sets: strengthSessionsWithoutSets,
    unclassified_sessions: unclassifiedSessions, uncertain_legacy_days: uncertainLegacyDays,
  };
}

function shift(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function mixedTrainingSummary(rows, end) {
  return { week: summarize(rows, shift(end, -6), end), month: summarize(rows, shift(end, -29), end) };
}

module.exports = { mixedTrainingSummary, classifySport };

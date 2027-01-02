const source = { name: "Synthetic Watch", bundle_identifier: "example.synthetic.watch", version: "1" };

function syntheticRecoveryHistory() {
  const observations = [];
  for (let day = 1; day <= 28; day++) {
    const date = `2027-03-${String(day).padStart(2, "0")}`;
    const previous = new Date(`${date}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    const before = previous.toISOString().slice(0, 10);
    const add = (metric, start, end, data, provenance = source) => observations.push({
      external_id: `synthetic-${date}-${metric}-${observations.length}`,
      metric, start_at: start, end_at: end, ...data, source: provenance,
    });
    for (const [start, end, category] of [
      [`${before}T22:00:00Z`, `${date}T02:00:00Z`, "asleep_core"],
      [`${date}T02:00:00Z`, `${date}T03:00:00Z`, "asleep_deep"],
      [`${date}T03:00:00Z`, `${date}T04:00:00Z`, "asleep_rem"],
      [`${date}T04:00:00Z`, `${date}T05:00:00Z`, "asleep_unspecified"],
      [`${before}T21:30:00Z`, `${date}T05:30:00Z`, "in_bed"],
    ]) add("sleep_analysis", start, end, { category });
    for (const [metric, value, unit] of [
      ["hrv_sdnn", day === 28 ? 200 : 40 + day % 5, "ms"],
      ["resting_heart_rate", 60, "bpm"], ["respiratory_rate", 16, "breaths/min"],
      ["body_mass", 70 + day % 3, "kg"], ["heart_rate", 64, "bpm"],
      ["sleeping_wrist_temperature", 35.5 + day % 3 / 10, "degC"],
      ["oxygen_saturation", 96, "%"], ["body_fat_percentage", 20, "%"],
      ["heart_rate_recovery_one_minute", 25, "bpm"],
    ]) add(metric, `${date}T01:00:00Z`, `${date}T01:00:00Z`, { value, unit });
    add("heart_rate", `${date}T13:00:00Z`, `${date}T13:00:00Z`, { value: 160, unit: "bpm" });
    for (const [metric, value, unit] of [
      ["step_count", 30, "count"], ["active_energy_burned", 12, "kcal"],
      ["basal_energy_burned", 100, "kcal"], ["walking_running_distance", 25, "m"],
      ["flights_climbed", 1, "count"],
    ]) add(metric, `${date}T00:00:00Z`, `${date}T03:00:00Z`, { value, unit });
    add("step_count", `${date}T01:00:00Z`, `${date}T03:00:00Z`, { value: 100, unit: "count" },
      { name: "Synthetic Phone", bundle_identifier: "example.synthetic.phone", version: "1" });
  }
  return observations;
}

module.exports = { syntheticRecoveryHistory };

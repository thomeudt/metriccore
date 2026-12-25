const { validDate } = require("./isoDate");
const { isDeepStrictEqual } = require("node:util");

const actualRules = {
  sleep_h: 24,
  morning_weight_kg: null,
  bia_body_fat_percent: null,
  bia_muscle_mass_percent: null,
  bia_water_percent: null,
  bia_bone_kg: null,
  "gym.RPE": 10,
  "gym.sets.*.reps": null,
  "gym.sets.*.load": null,
  "ride.duration_min": null,
  "ride.NP_W": null,
  "ride.avg_HR": null,
  "ride.cadence_rpm": null,
  "ride.distance_km": null,
  "ride.RPE": 10,
  "ride.carbs_g_per_h": null,
  "nutrition.totals_P_g": null,
  "nutrition.totals_C_g": null,
  "nutrition.totals_F_g": null,
  "nutrition.totals_kcal": null,
  "nutrition.hydration_total_l": null,
  "body.arms_unflexed_L_cm": null,
  "body.arms_unflexed_R_cm": null,
  "body.arms_flexed_L_cm": null,
  "body.arms_flexed_R_cm": null,
  "body.quads_15cm_L_cm": null,
  "body.quads_15cm_R_cm": null,
  "body.quads_50_L_cm": null,
  "body.quads_50_R_cm": null,
  "body.calves_max_L_cm": null,
  "body.calves_max_R_cm": null,
  "body.calves_L_cm": null,
  "body.calves_R_cm": null,
  "body.shoulders_cm": null,
  "body.chest_cm": null,
  "body.waist_cm": null,
  "body.navel_cm": null,
};
const planRules = {
  "ride.targets.duration_min": null,
  "ride.targets.NP_W": null,
  "ride.targets.cadence_rpm": null,
  "ride.targets.RPE": 10,
  "nutrition.day_targets.protein_g": null,
  "nutrition.day_targets.carbs_g": null,
  "nutrition.day_targets.fat_g": null,
};
const measurementFields = [
  "weight_kg", "shoulders_cm", "waist_narrow_cm", "navel_cm",
  "arm_l_unflexed_cm", "arm_r_unflexed_cm", "arm_l_flexed_cm", "arm_r_flexed_cm",
  "quad_l_15_cm", "quad_r_15_cm", "quad_l_50_cm", "quad_r_50_cm",
  "calf_l_cm", "calf_r_cm",
];
const measurementRules = Object.fromEntries(measurementFields.map((field) => [field, null]));

function violations(value, rules) {
  const found = [];
  function visit(current, parts, index, path, max, item) {
    if (index === parts.length) {
      if (current === undefined || current === null || current === "") return;
      if (typeof current !== "number" || !Number.isFinite(current) ||
          current < 0 || (max !== null && current > max)) {
        found.push({ path, value: current, item });
      }
      return;
    }
    if (parts[index] === "*") {
      if (Array.isArray(current)) current.forEach((item) => visit(item, parts, index + 1, `${path}[]`, max, item));
    } else if (current !== null && typeof current === "object" && !Array.isArray(current)) {
      const key = parts[index];
      visit(current[key], parts, index + 1, path ? `${path}.${key}` : key, max, item);
    }
  }
  for (const [path, max] of Object.entries(rules)) visit(value, path.split("."), 0, "", max);
  return found;
}

function validateChanged(value, previous, rules, validateDate = false) {
  const old = violations(previous, rules);
  const next = violations(value, rules);
  if (validateDate) {
    if (previous && !validDate(previous.date)) old.push({ path: "date", value: previous.date });
    if (!validDate(value?.date)) next.push({ path: "date", value: value?.date });
  }
  const exceptions = new Map();
  const key = (entry) => `${entry.path}\0${JSON.stringify(entry.value)}`;
  for (const entry of old) {
    const items = exceptions.get(key(entry)) ?? [];
    items.push(entry.item);
    exceptions.set(key(entry), items);
  }
  for (const invalid of next) {
    const items = exceptions.get(key(invalid)) ?? [];
    const match = items.findIndex((item) => isDeepStrictEqual(item, invalid.item));
    if (match === -1) {
      const error = new Error(`Invalid value at ${invalid.path}`);
      error.status = 400;
      throw error;
    }
    items.splice(match, 1);
  }
  return next.length > 0;
}

module.exports = { actualRules, planRules, measurementFields, measurementRules, validateChanged };

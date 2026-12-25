export const actualGroups = [
  ["Morgenwerte", [
    ["Schlaf (h)", ["observations", "sleep_h"], "number", 24],
    ["Körpergewicht (kg)", ["observations", "morning_weight_kg"], "number"],
    ["Stress", ["observations", "stress"], "choice", ["grün", "gelb", "rot"]],
    ["Energie", ["observations", "morning_check", "energy"], "choice", ["fit", "mittel", "müde"]],
    ["Muskelkater", ["observations", "morning_check", "soreness"], "choice", ["keiner", "leicht", "stark"]],
    ["Beschwerden", ["observations", "morning_check", "discomfort"], "choice", ["keine"]],
    ["Notizen zum Tag", ["observations", "day_notes"], "text"],
    ["Körperfett % (BIA)", ["observations", "bia_body_fat_percent"], "number"],
    ["Muskelmasse % (BIA)", ["observations", "bia_muscle_mass_percent"], "number"],
    ["Wasser % (BIA)", ["observations", "bia_water_percent"], "number"],
    ["Knochenmasse kg (BIA)", ["observations", "bia_bone_kg"], "number"],
  ]],
  ["Ernährung", [
    ["Vor dem Training", ["nutrition", "pre_desc"], "text"],
    ["Frühstück", ["nutrition", "breakfast_desc"], "text"],
    ["Mittagessen", ["nutrition", "lunch_desc"], "text"],
    ["Abendessen", ["nutrition", "dinner_desc"], "text"],
    ["Snacks", ["nutrition", "snacks_desc"], "text"],
    ["Protein (g)", ["nutrition", "totals_P_g"], "number"],
    ["Kohlenhydrate (g)", ["nutrition", "totals_C_g"], "number"],
    ["Fett (g)", ["nutrition", "totals_F_g"], "number"],
    ["Energie (kcal)", ["nutrition", "totals_kcal"], "number"],
    ["Flüssigkeit (l)", ["nutrition", "hydration_total_l"], "number"],
  ]],
  ["Körperumfänge", [
    ["Arm links unangespannt (cm)", ["observations", "body", "arms_unflexed_L_cm"], "number"],
    ["Arm rechts unangespannt (cm)", ["observations", "body", "arms_unflexed_R_cm"], "number"],
    ["Arm links angespannt (cm)", ["observations", "body", "arms_flexed_L_cm"], "number"],
    ["Arm rechts angespannt (cm)", ["observations", "body", "arms_flexed_R_cm"], "number"],
    ["Oberschenkel links 15 cm", ["observations", "body", "quads_15cm_L_cm"], "number"],
    ["Oberschenkel rechts 15 cm", ["observations", "body", "quads_15cm_R_cm"], "number"],
    ["Oberschenkel links 50 cm", ["observations", "body", "quads_50_L_cm"], "number"],
    ["Oberschenkel rechts 50 cm", ["observations", "body", "quads_50_R_cm"], "number"],
    ["Wade links (cm)", ["observations", "body", "calves_L_cm"], "number"],
    ["Wade rechts (cm)", ["observations", "body", "calves_R_cm"], "number"],
    ["Wade links maximal (cm)", ["observations", "body", "calves_max_L_cm"], "number"],
    ["Wade rechts maximal (cm)", ["observations", "body", "calves_max_R_cm"], "number"],
    ["Schultern (cm)", ["observations", "body", "shoulders_cm"], "number"],
    ["Brust (cm)", ["observations", "body", "chest_cm"], "number"],
    ["Taille (cm)", ["observations", "body", "waist_cm"], "number"],
    ["Nabel (cm)", ["observations", "body", "navel_cm"], "number"],
  ]],
  ["Ergänzungen", [
    ["Kreatin eingenommen (Ja/Nein)", ["supplements", "creatin_taken"], "boolean"],
    ["Kreatin eingenommen", ["supplements", "creatine_5g_taken"], "taken"],
    ["Kreatin-Zeitpunkt", ["supplements", "creatine_time"], "text"],
    ["Tagesnotiz", ["notes"], "text"],
  ]],
];
export const planGroups = [
  ["Ernährungsplan", [
    ["Vor dem Training", ["nutrition", "pre_gym", "desc"], "text"],
    ["Protein-Ziel (g)", ["nutrition", "day_targets", "protein_g"], "number"],
    ["Kohlenhydrat-Ziel (g)", ["nutrition", "day_targets", "carbs_g"], "number"],
    ["Fett-Ziel (g)", ["nutrition", "day_targets", "fat_g"], "number"],
    ["Ernährungsnotiz", ["nutrition", "day_targets", "notes"], "text"],
  ]],
  ["Ergänzungen und Notiz", [
    ["Kreatin geplant", ["supplements", "creatine_5g"], "boolean"],
    ["Citrullin geplant", ["supplements", "citrulline_malat"], "boolean"],
    ["Koffein geplant", ["supplements", "caffeine"], "boolean"],
    ["Tagesnotiz", ["notes"], "text"],
  ]],
];

export function fieldValue(day, path, type) {
  let value = day;
  for (const key of path) {
    if (value == null) return { value: null, compatible: true };
    if (typeof value !== "object" || Array.isArray(value)) return { compatible: false };
    value = value[key];
  }
  const expected = type === "number" ? "number" : type === "boolean" ? "boolean" : "string";
  return { value, compatible: value == null ||
    (typeof value === expected && (type !== "taken" || ["yes", "no"].includes(value))) };
}

export function invalidSessionDayField(kind, day, previous) {
  const groups = kind === "plans" ? planGroups : actualGroups;
  for (const [, fields] of groups) {
    for (const [label, path, type, max] of fields) {
      const { value, compatible } = fieldValue(day, path, type);
      const old = fieldValue(previous, path, type);
      if (compatible && type === "number" && value != null &&
          (!Number.isFinite(value) || value < 0 || (max != null && value > max)) &&
          !Object.is(value, old.value)) return label;
    }
  }
  if (kind === "actuals") {
    const oldSessions = new Map((previous.sessions || []).map((session) => [session.session_id, session]));
    for (const session of day.sessions || []) {
      const old = oldSessions.get(session.session_id)?.measured;
      for (const field of ["NP_W", "distance_km", "avg_HR", "HR_drift_pct", "HF_drift_pct", "RPE"]) {
        const value = session.measured?.[field];
        if (value == null || Object.is(value, old?.[field])) continue;
        if (typeof value !== "number" || !Number.isFinite(value) ||
            (field !== "HR_drift_pct" && field !== "HF_drift_pct" && value < 0) ||
            (field === "RPE" && value > 10)) return field;
      }
      for (const field of ["achilles_0_10", "knee_0_10", "shoulder_0_10"]) {
        const value = session.measured?.feels?.[field];
        if (value == null || Object.is(value, old?.feels?.[field])) continue;
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10) return field;
      }
    }
  }
  return null;
}

// src/utils.js

export const initializeActualsFromPlan = (plan) => {
  // Grundgerüst für DailyActuals (bleibt unverändert)
  const actuals = {
    version: "DAILY_ACTUALS v1",
    date: plan.date || new Date().toISOString().split("T")[0],
    stress: "grün",
    sleep_h: 0,
    morning_weight_kg: 0,
    gym: {
      done: plan.gym?.planned || false,
      session_type: plan.gym?.session_type || "",
      sets: [],
      feels: { achilles_0_10: 0, knee_0_10: 0, shoulder_0_10: 0 },
      pump_notes: "",
    },
    ride: {
      done: plan.ride?.planned || false,
      duration_min: plan.ride?.targets?.duration_min || 0,
      NP_W: 0,
      avg_HR: 0,
      HF_drift_pct: 0,
      RPE: plan.ride?.targets?.RPE || 0,
      carbs_g_per_h: plan.nutrition?.on_ride?.carbs_g_per_h || 0,
      notes: "",
    },
    nutrition: {
      pre_desc: plan.nutrition?.pre_gym?.notes || "",
      breakfast_desc: "",
      lunch_desc: "",
      dinner_desc: "",
      snacks_desc: "",
      totals_P_g: 0,
      totals_C_g: 0,
      totals_F_g: 0,
      hydration_total_l: 0,
    },
    supps: {
      creatine_5g_taken: "no",
      creatine_time: "",
    },
     body: {
      arms_unflexed_L_cm: 0,
      arms_unflexed_R_cm: 0,
      arms_flexed_L_cm: 0,
      arms_flexed_R_cm: 0,
      quads_15cm_L_cm: 0,
      quads_15cm_R_cm: 0,
      quads_50_L_cm: 0,
      quads_50_R_cm: 0,
      calves_max_L_cm: 0,
      calves_max_R_cm: 0,
      shoulders_cm: 0,
      chest_cm: 0,
      waist_cm: 0,
      navel_cm: 0,
    },
    notes: "",
  };

  // *** OPTIMIERTE LOGIK FÜR GYM SETS MIT RANGES ***
  if (plan.gym?.targets) {
    plan.gym.targets.forEach((target) => {
      // Diese Regex erkennt jetzt auch Ranges wie "8-10" oder "8–12"
      const setsMatch = target.sets.match(/(\d+)x([\d–-]+)/);

      if (setsMatch) {
        const numSets = parseInt(setsMatch[1], 10);
        const repsString = setsMatch[2]; // z.B. "12" oder "8-10"

        // Nimmt die erste Zahl aus dem String (z.B. die "8" aus "8-10") für die Vorbelegung des Input-Feldes
        const repsForInput = parseInt(repsString.split(/[-–]/)[0], 10);

        for (let i = 0; i < numSets; i++) {
          actuals.gym.sets.push({
            // Originale Plan-Daten
            exercise: target.exercise,
            ...Object.fromEntries(["exercise_id", "variant_id", "personal_exercise_id"]
              .filter((key) => target[key] != null).map((key) => [key, target[key]])),
            planned_reps: repsString, // Speichert den vollen String, z.B. "8-10"
            planned_load: target.load || "N/A",

            // Felder für die tatsächliche Eingabe (Actuals)
            reps: repsForInput, // Wird mit dem unteren Wert des Bereichs vorbelegt
            load: 0,
            RIR: target.RIR || "",
            tempo: target.tempo || "",
            notes: "",
          });
        }
      }
    });
  }

  return actuals;
};


// Ersetzt typografische Quotes durch ASCII-Quotes, NBSP -> Space
export function sanitizeJsonQuotes(input) {
  if (typeof input !== "string") return input;
  return input
    // Double quotes (oben/unten/links/rechts, Guillemets)
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    // Single quotes (oben/unten/links/rechts)
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    // Non-breaking space
    .replace(/\u00A0/g, " ");
}

export function hasTypographicQuotes(input) {
  if (typeof input !== "string") return false;
  return /[\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u00AB\u00BB]/.test(input);
}

const DRAFT_SECTIONS = ["gym", "ride", "nutrition", "supps", "body"];

// Leerer Tag ohne Plan: nichts gilt als erledigt oder gemessen
export function blankActuals(date) {
  const draft = initializeActualsFromPlan({ date });
  delete draft.sleep_h;
  delete draft.morning_weight_kg;
  delete draft.stress;
  return draft;
}

// Ergaenzt fehlende Bereiche, damit jeder gespeicherte Tag bearbeitbar ist
export function withDraftSections(data) {
  const blank = blankActuals(data.date);
  const copy = structuredClone(data);
  for (const key of DRAFT_SECTIONS) copy[key] = { ...blank[key], ...copy[key] };
  copy.gym.feels = { ...blank.gym.feels, ...copy.gym.feels };
  if (!Array.isArray(copy.gym.sets)) copy.gym.sets = [];
  return copy;
}

// Messwerte und Erledigtes bleiben, der Plan fuellt nur, was noch leer ist
export function mergePlanIntoEntry(planned, saved) {
  const merged = withDraftSections({ ...planned, ...saved });
  for (const key of DRAFT_SECTIONS) merged[key] = { ...planned[key], ...merged[key] };
  if (!merged.gym.sets.length) merged.gym.sets = planned.gym.sets;
  merged.gym.session_type ||= planned.gym.session_type;
  merged.ride.type ||= planned.ride.type;
  return merged;
}

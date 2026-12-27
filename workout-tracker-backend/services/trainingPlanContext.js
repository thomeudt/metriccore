// Helper: Sicheres JSON-Parsing
function safeParseJson(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

// Aktive Override fuer ein Datum aus einer Liste von Overrides waehlen
function pickActiveOverride(overrides, dateIso) {
  const list = Array.isArray(overrides) ? overrides : [];
  return (
    list.find((o) => o?.start_date && o?.end_date && isoInRange(dateIso, o.start_date, o.end_date)) ||
    null
  );
}


// Kontext für einen bestimmten Tag aus dem User-Plan extrahieren (detailliert)
function buildPlanContextForUserAndDate(planVariantRaw, targetDateIso) {
  const planVariant = normalizePlanVariant(planVariantRaw);
  if (!planVariant) return null;
  if (typeof targetDateIso !== "string") {
    throw new TypeError("targetDateIso must be a string");
  }

  const plan = planVariant.data || {};
  const training = plan.training || {};

  const macrocycle = training.macrocycle || [];
  const activePhase = pickActivePhase(macrocycle, targetDateIso);

  // Pick phase-specific weekly template if available (PLAN v2 compiled => weekly_template_phase1..N)
  let weeklyTemplate = activePhase?.weekly_template || null;
  if (!weeklyTemplate && activePhase && Array.isArray(macrocycle)) {
    const idx = macrocycle.findIndex(
      (p) =>
        p === activePhase ||
        (p &&
          activePhase &&
          p.start_date === activePhase.start_date &&
          p.end_date === activePhase.end_date &&
          String(p.name || "") === String(activePhase.name || ""))
    );
    if (idx >= 0) {
      const key = `weekly_template_phase${idx + 1}`;
      weeklyTemplate = training[key] || null;
    }
  }

  // Fallbacks
  weeklyTemplate =
    weeklyTemplate ||
    training.weekly_template_default ||
    (activePhase && training.weekly_template_phase1) ||
    training.weekly_template ||
    null;

  const overrides = training.microcycle_overrides || [];
  const activeOverride = pickActiveOverride(overrides, targetDateIso);

  // Override-Woche hat Prioritaet, wenn vorhanden
  const effectiveWeeklyTemplate =
    activeOverride?.suggested_week_compiled || weeklyTemplate;



  const weekday = getWeekdayKey(targetDateIso);
  const dayCfg =
    effectiveWeeklyTemplate && weekday && typeof effectiveWeeklyTemplate[weekday] === "object"
      ? effectiveWeeklyTemplate[weekday]
      : null;


  const isGymLike = String(dayCfg?.type || "").toLowerCase().includes("gym");
  const gymClosedDates = activeOverride?.constraints?.gym_closed_dates || [];
  const gymClosedToday = Array.isArray(gymClosedDates) && gymClosedDates.includes(targetDateIso);

  let finalDayCfg = dayCfg;

  if (gymClosedToday && isGymLike) {
    finalDayCfg = {
      type: "Rest",
      session: "Gym closed",
      notes: "Gym closed today. Convert to rest / walk / mobility.",
    };
  }

  const trainingDay = {
    date: targetDateIso,
    weekday: weekday || null,
    template: {
      type: finalDayCfg?.type ?? null,
      session: finalDayCfg?.session ?? null,
      notes: finalDayCfg?.notes ?? "",
    },
    // optional: flat fields (falls du sie irgendwo anders brauchst)
    type: finalDayCfg?.type ?? null,
    session: finalDayCfg?.session ?? null,
    notes: finalDayCfg?.notes ?? "",
  };
  const dayTemplate = { weekday, config: finalDayCfg || {} };
  const nutrition = deriveNutritionTargetsForDay(plan, activePhase, dayTemplate);





  const goals = plan.goals || {};
  const bike = goals.performance?.bike || {};
  const index = activePhase ? macrocycle.indexOf(activePhase) + 1 : null;
  const phaseKey = activePhase?.phase_id;
  const ftpTarget = activePhase?.ftp_target_W
    ?? (phaseKey ? bike.ftp_targets_W?.[phaseKey] : null)
    ?? (index ? bike.ftp_targets_W?.[`p${index}`] ?? bike[`ftp_target_phase${index}_W`] : null)
    ?? bike.ftp_target_W;
  const bodyGoal = findBodyCompGoalForDate(plan, targetDateIso);
  const annualGoal = goals.body_comp?.[`summer_${targetDateIso.slice(0, 4)}`];
  const goalWeight = goals.long_term_weight_goal_kg
    ?? goals.body_comp?.target_weight_kg
    ?? annualGoal?.target_weight_kg;
  return {
    masterplan_version: planVariant.version ?? null,
    strategy: plan.strategy || "",
    goals,
    ftp_target: Number.isFinite(ftpTarget) ? ftpTarget : null,
    body_comp_goal: activePhase?.target_weight_kg != null
      ? { ...bodyGoal, target_weight_kg: activePhase.target_weight_kg } : bodyGoal,
    long_term_weight_goal_kg: Number.isFinite(goalWeight) ? goalWeight : null,
    plan_id: planVariant.id,
    plan_label: planVariant.label,
    macro_phase: activePhase || null,
    training_day: trainingDay,
    nutrition: nutrition || plan.nutrition || null,
    logging_rules: plan.logging?.rules || null,
    constraints: plan.constraints || null,
    performance_goals: plan.goals?.performance || null,
    active_override: activeOverride
      ? { override_id: activeOverride.override_id, type: activeOverride.type, notes: activeOverride.notes }
      : null,

  };

}


// Wochentag-Key aus ISO-Datum extrahieren
function getWeekdayKey(dateIso) {
  if (typeof dateIso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  // Midday UTC avoids DST/offset edge cases
  const d = new Date(`${dateIso}T12:00:00Z`);
  const names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  return names[d.getUTCDay()];
}



// Body-Composition-Ziel für ein Datum finden
function findBodyCompGoalForDate(planData, dateIso) {
  const bc = planData?.goals?.body_comp;
  if (!bc) return null;

  let best = null;

  for (const [key, value] of Object.entries(bc)) {
    const m = key.match(/(\d{4}_\d{2}_\d{2})_(\d{4}_\d{2}_\d{2})/);
    if (!m) continue;

    const start = m[1].replace(/_/g, "-");
    const end = m[2].replace(/_/g, "-");

    if (start <= dateIso && dateIso <= end) {
      best = {
        key,
        start_date: start,
        end_date: end,
        ...value,
      };
    }
  }

  return best;
}

//  Ernährungsziele für einen Tag ableiten
function deriveNutritionTargetsForDay(planData, macroPhase, dayTemplate) {
  const plan = planData?.data || planData;
  if (!plan?.nutrition || !macroPhase) return null;

  const rules = plan.nutrition.rules || {};

  const proteinMin = Number.isFinite(rules.protein_min_g)
    ? rules.protein_min_g
    : (() => {
      const m = String(rules.protein_rule || "").match(/(\d+)/);
      return m ? parseInt(m[1], 10) : 160;
    })();

  const fatFloor = Number.isFinite(rules.fat_floor_g) ? rules.fat_floor_g : 60;

  const dayType = dayTemplate?.config?.type || null;
  const t = String(dayType || "").toLowerCase();
  const isRide = t.includes("ride");
  const isGym = t.includes("gym") || t.includes("mixed") || t.includes("posterior") || t.includes("quad");

  const carbsRange = isRide ? [260, 380] : isGym ? [220, 320] : [160, 240];

  return {
    source_phase: macroPhase?.name || null,
    day_type: dayType,
    targets: {
      protein_g: [proteinMin, proteinMin + 20],
      carbs_g: carbsRange,
      fat_g: [fatFloor, fatFloor + 20],
    },
    rules,
  };
}



function normalizePlanVariant(planVariant) {
  if (!planVariant) return null;

  // Case A: already wrapped { id, label, description, data }
  if (planVariant.data && typeof planVariant.data === "object") {
    // manchmal doppelt genestet, je nach Loader: { data: { id, label, data: {...} } }
    if (planVariant.data.data && planVariant.data.id) {
      return planVariant.data; // unwrap one level
    }
    return planVariant;
  }

  // Case B: data-only object (legacy or wrong loader output)
  return {
    id: planVariant.id || null,
    label: planVariant.label || planVariant.id || "Plan",
    description: planVariant.description || "",
    data: planVariant,
  };
}


function parsePhaseRange(phase) {
  if (!phase) return null;

  // v1 style
  if (phase.start_date && phase.end_date) {
    return { start: phase.start_date, end: phase.end_date };
  }

  // v2 style, z.B. "2025-12-22 to 2025-12-29"
  if (typeof phase.dateRange === "string") {
    const m = phase.dateRange.match(/(\d{4}-\d{2}-\d{2})\s*to\s*(\d{4}-\d{2}-\d{2})/i);
    if (m) return { start: m[1], end: m[2] };
  }

  return null;
}

function isoInRange(dateIso, startIso, endIso) {
  return dateIso >= startIso && dateIso <= endIso;
}

function phaseProgress(phase, date) {
  if (!phase?.start_date || !phase?.end_date) return null;
  const diff = (from, to) => Math.floor((new Date(to + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / 86400000);
  const total = diff(phase.start_date, phase.end_date) + 1;
  const elapsed = Math.min(Math.max(diff(phase.start_date, date) + 1, 0), total);
  return { total_days: total, elapsed_days: elapsed, remaining_days: Math.max(total - elapsed, 0), pct: total ? Math.round((elapsed / total) * 100) : null };
}

function buildDashboardPlanFields(variant, date) {
  const context = variant ? buildPlanContextForUserAndDate(variant, date) : null;
  const plan = (variant?.data || variant) || {};
  const milestones = Array.isArray(plan?.goals?.milestones) ? plan.goals.milestones : [];
  const macro = context?.macro_phase || null;
  const anchor = (macro?.end_date && milestones.find((item) => item.date === macro.end_date)) ||
    milestones.filter((item) => item?.date && item.date >= date)
      .sort((a, b) => a.date.localeCompare(b.date))[0] || null;
  return {
    plan_id: variant?.id ?? null,
    masterplan_version: context?.masterplan_version ?? null,
    strategy: context?.strategy ?? "",
    date,
    snapshot: { ftp_target: context?.ftp_target ?? null },
    macro_phase: macro,
    macro_phase_progress: phaseProgress(macro, date),
    macrocycle: plan?.training?.macrocycle?.map((phase) => ({
      name: phase.name, start_date: phase.start_date, end_date: phase.end_date,
    })) || [],
    milestones,
    cycle_goal: anchor ? { date: anchor.date, label: anchor.label || null, targets: anchor.targets || null } : null,
    long_term_weight_goal_kg: context?.long_term_weight_goal_kg ?? null,
    body_comp_goal: context?.body_comp_goal || null,
    training_day: context?.training_day || null,
    nutrition: context?.nutrition || null,
    logging_rules: context?.logging_rules || null,
    performance_goals: context?.performance_goals || null,
    override: context?.active_override || null,
  };
}

function pickActivePhase(macrocycle, dateIso) {
  const phases = Array.isArray(macrocycle) ? macrocycle : [];

  // 1) direct hit
  for (const ph of phases) {
    const r = parsePhaseRange(ph);
    if (r && isoInRange(dateIso, r.start, r.end)) return ph;
  }

  // A gap or an expired cycle has no active phase.
  return null;
}







module.exports = {
  safeParseJson,
  buildPlanContextForUserAndDate,
  buildDashboardPlanFields,
  findBodyCompGoalForDate,
  getWeekdayKey,
  deriveNutritionTargetsForDay,
  normalizePlanVariant,
  parsePhaseRange,
  pickActivePhase,
  isoInRange,
  phaseProgress,
};

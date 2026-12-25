const express = require("express");
const { requireUser } = require("../config/auth");
const {
  getUserPlanVariant,
  getPlanVariants,
  getAvailablePlans,
  getUserSettings,
  upsertUserPlan,
  loadAllPlans,
} = require("../config/plans");
const { safeParseJson, buildPlanContextForUserAndDate } = require("../services/trainingPlanContext");

function isIsoDateString(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function diffDays(aIso, bIso) {
  return Math.floor((new Date(bIso + "T00:00:00Z") - new Date(aIso + "T00:00:00Z")) / 86400000);
}

function phaseProgress(phase, todayIso) {
  if (!phase?.start_date || !phase?.end_date) return null;
  const total = diffDays(phase.start_date, phase.end_date) + 1;
  const elapsed = Math.min(Math.max(diffDays(phase.start_date, todayIso) + 1, 0), total);
  return { total_days: total, elapsed_days: elapsed, remaining_days: Math.max(total - elapsed, 0), pct: total ? Math.round((elapsed / total) * 100) : null };
}

function createTrainingRouter(db) {
  const router = express.Router();
  try {
    loadAllPlans();
  } catch (e) {
    console.error("loadAllPlans() failed:", e);
  }

  router.get(["/api/coach/dashboard", "/api/training/dashboard"], async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { userId } = user;
    const targetDate = isIsoDateString(req.query.date)
      ? req.query.date : new Date().toISOString().slice(0, 10);
    try {
      const userPlanVariant = await getUserPlanVariant(db, userId);
      const planContext = userPlanVariant
        ? buildPlanContextForUserAndDate(userPlanVariant, targetDate) : null;
      const latestRow = await new Promise((resolve, reject) => {
        db.get(
          "SELECT id, date, data FROM actuals WHERE user_id = ? ORDER BY date DESC LIMIT 1",
          [userId],
          (err, row) => {
            if (err) return reject(err);
            if (!row) return resolve(null);
            resolve({ id: row.id, date: row.date, data: safeParseJson(row.data) });
          },
        );
      });
      const macro = planContext?.macro_phase || null;
      const snapshot = {
        latest_date: latestRow?.date || null,
        latest_weight_kg: latestRow?.data?.morning_weight_kg ?? null,
        latest_stress: latestRow?.data?.stress ?? null,
        ftp_target: planContext?.ftp_target ?? null,
      };
      const plan = (userPlanVariant?.data || userPlanVariant) || {};
      const milestones = Array.isArray(plan?.goals?.milestones) ? plan.goals.milestones : [];
      const phaseEnd = planContext?.macro_phase?.end_date || null;
      const milestoneForPhaseEnd = phaseEnd ? milestones.find((m) => m.date === phaseEnd) : null;
      const nextMilestone = milestones.filter((m) => m?.date && m.date >= targetDate)
        .sort((a, b) => a.date.localeCompare(b.date))[0] || null;
      const anchor = milestoneForPhaseEnd || nextMilestone;
      const cycleGoal = anchor ? {
        date: anchor.date,
        label: anchor.label || null,
        targets: anchor.targets || null,
      } : null;
      res.set("Cache-Control", "no-store");
      return res.json({
        plan_id: userPlanVariant?.id ?? null,
        masterplan_version: planContext?.masterplan_version ?? null,
        strategy: planContext?.strategy ?? "",
        date: targetDate,
        snapshot,
        macro_phase: macro,
        macro_phase_progress: phaseProgress(macro, targetDate),
        macrocycle: (userPlanVariant?.data || userPlanVariant)?.training?.macrocycle?.map((p) => ({
          name: p.name, start_date: p.start_date, end_date: p.end_date,
        })) || [],
        milestones,
        cycle_goal: cycleGoal,
        long_term_weight_goal_kg: planContext?.long_term_weight_goal_kg ?? null,
        body_comp_goal: planContext?.body_comp_goal || null,
        training_day: planContext?.training_day || null,
        nutrition: planContext?.nutrition || null,
        logging_rules: planContext?.logging_rules || null,
        performance_goals: planContext?.performance_goals || null,
        override: planContext?.active_override || null,
      });
    } catch (e) {
      console.error("Error in training dashboard:", e);
      return res.status(500).json({ error: "Internal error in dashboard." });
    }
  });

  router.post(["/api/coach/plans/reload", "/api/training/plans/reload"], async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      loadAllPlans();
    } catch (e) {
      console.error("loadAllPlans() failed:", e);
      return res.status(500).json({ error: "Plans reload failed." });
    }
    return res.json({ message: "Plans reloaded.", available: Object.keys(getPlanVariants()) });
  });

  router.get(["/api/coach/plans", "/api/training/plans"], async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const list = [...(await getAvailablePlans(db, user.userId)).values()].map((p) => ({
        id: p.id, label: p.label, description: p.description,
      }));
      res.json({ plans: list });
    } catch (e) {
      console.error("Error reading plans:", e);
      res.status(500).json({ error: "Konnte Plaene nicht laden." });
    }
  });

  router.get(["/api/coach/plan/selection", "/api/training/plan/selection"], async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      const settings = await getUserSettings(db, user.userId);
      res.json({ plan_id: settings?.plan_id || null });
    } catch (e) {
      console.error("Error reading plan selection:", e);
      res.status(500).json({ error: "Konnte Plan-Auswahl nicht laden." });
    }
  });

  router.post(["/api/coach/plan/selection", "/api/training/plan/selection"], async (req, res) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const { plan_id } = req.body || {};
    if (!plan_id) return res.status(400).json({ error: "plan_id fehlt." });
    try {
      if (!(await getAvailablePlans(db, user.userId)).has(plan_id)) {
        return res.status(400).json({ error: "Unbekannte plan_id." });
      }
      await upsertUserPlan(db, user.userId, plan_id);
      res.json({ message: "Plan-Auswahl aktualisiert.", plan_id });
    } catch (e) {
      console.error("Error writing plan selection:", e);
      res.status(500).json({ error: "Konnte Plan-Auswahl nicht speichern." });
    }
  });
  return router;
}

module.exports = createTrainingRouter;

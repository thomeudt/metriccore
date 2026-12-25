// plans.js
// Loads plan variants from /plans directory.
// Supports:
//  - Plan.json v1 style (single plan object with {id,label,description,data})
//  - PLAN v2 planpack style (package with {version:"PLAN v2", athletes, blueprints, library, plans})
//
// For PLAN v2, we "compile" each plan instance into a v1-like structure so the existing
// training context code can keep using plan.data.training.macrocycle + weekly_template_phaseX.

const fs = require("fs");
const { loadActive, findEditedPlanId, loadStoredPlans } = require("../services/masterplan");
const path = require("path");

const PLANS_DIR = path.join(process.cwd(), "plans");

// ---------- helpers ----------
function isObject(x) {
  return x && typeof x === "object" && !Array.isArray(x);
}

function safeReadJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch (e) {
    console.warn("[plans] skip invalid json:", filePath, e.message);
    return null;
  }
}

function isPlanpackV2(root) {
  if (!isObject(root)) return false;
  const v = String(root.version || "");
  if (!v.toLowerCase().includes("plan v2")) return false;
  return (
    Array.isArray(root.plans) &&
    Array.isArray(root.blueprints) &&
    Array.isArray(root.athletes) &&
    isObject(root.library)
  );
}

function mapType(t) {
  const s = String(t || "").toLowerCase();
  if (s === "gym") return "Gym";
  if (s === "ride") return "Ride";
  if (s === "rest") return "Rest";
  if (s === "mixed") return "Mixed";
  if (s === "rest_or_optional_ride") return "Rest_or_optional_ride";
  if (!s) return "Mixed";
  // keep unknown types stable but readable
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function buildPackIndexes(pack) {
  const athletesById = {};
  const blueprintsById = {};
  const strengthTemplates = (pack.library?.session_templates?.strength) || {};
  const enduranceTemplates = (pack.library?.session_templates?.endurance) || {};
  const otherTemplates = (pack.library?.session_templates?.other) || {};

  for (const a of pack.athletes || []) {
    if (a && a.athlete_id) athletesById[a.athlete_id] = a;
  }
  for (const b of pack.blueprints || []) {
    if (b && b.blueprint_id) blueprintsById[b.blueprint_id] = b;
  }

  function resolveTemplate(ref) {
    if (!ref) return null;
    return (
      strengthTemplates[ref] ||
      enduranceTemplates[ref] ||
      otherTemplates[ref] ||
      null
    );
  }

  function resolveTemplateLabel(ref) {
    const t = resolveTemplate(ref);
    return t?.label || ref || "";
  }

  function buildGymSessionTemplatesMap() {
    const out = {};
    for (const [ref, tpl] of Object.entries(strengthTemplates)) {
      if (!tpl) continue;
      const key = tpl.label || ref;
      out[key] = tpl;
    }
    return out;
  }

  function buildRideSessionTemplatesMap() {
    const out = {};
    for (const [ref, tpl] of Object.entries(enduranceTemplates)) {
      if (!tpl) continue;
      const key = tpl.label || ref;
      out[key] = tpl;
    }
    return out;
  }

  return {
    athletesById,
    blueprintsById,
    resolveTemplate,
    resolveTemplateLabel,
    gymSessionTemplatesMap: buildGymSessionTemplatesMap(),
    rideSessionTemplatesMap: buildRideSessionTemplatesMap(),
  };
}

function compileWeeklyTemplate(weeklyTemplate, idx) {
  // weeklyTemplate: { monday: {type, template_ref, notes, options?}, ... }
  // Output v1-ish: { monday: {type, session, notes}, ... }
  const out = {};
  if (!isObject(weeklyTemplate)) return out;

  const days = Object.keys(weeklyTemplate);
  for (const dayKey of days) {
    const entry = weeklyTemplate[dayKey];
    if (!isObject(entry)) continue;

    // Primary (template_ref)
    if (entry.template_ref) {
      out[dayKey] = {
        type: mapType(entry.type),
        session: idx.resolveTemplateLabel(entry.template_ref),
        notes: String(entry.notes || ""),
      };
      continue;
    }

    // Options (array)
    if (Array.isArray(entry.options) && entry.options.length > 0) {
      const getRef = (o) => (typeof o === "string" ? o : o?.template_ref);

      const labels = entry.options
        .map((o) => idx.resolveTemplateLabel(getRef(o)))
        .filter(Boolean);

      const notesParts = entry.options
        .map((o) => {
          const ref = getRef(o);
          const lbl = idx.resolveTemplateLabel(ref);
          const n = typeof o === "string" ? "" : String(o?.notes || "");
          return lbl ? `${lbl}${n ? `: ${n}` : ""}` : "";
        })
        .filter(Boolean);

      const baseNotes = String(entry.notes || "").trim();
      const optNotes = notesParts.join(" | ");

      out[dayKey] = {
        type: mapType(entry.type || "mixed"),
        session: labels.join(" OR ") || "Optional",
        notes: [baseNotes, optNotes].filter(Boolean).join(" | "),
      };
      continue;
    }


    // Fallback
    out[dayKey] = {
      type: mapType(entry.type),
      session: String(entry.session || entry.label || ""),
      notes: String(entry.notes || ""),
    };

  }
  return out;
}

function compilePlanpackV2Plan(plan, pack, sourceName) {
  const idx = buildPackIndexes(pack);

  const athlete = idx.athletesById[plan.athlete_id];
  const blueprint = idx.blueprintsById[plan.blueprint_id];

  if (!blueprint) {
    console.warn(
      "[plans] PLAN v2: missing blueprint for plan:",
      plan.plan_id,
      "blueprint_id:",
      plan.blueprint_id,
      "source:",
      sourceName
    );
  }

  const profile = athlete?.profile || {};
  const meta = {
    athlete_name: profile.athlete_name || profile.name || "",
    height_cm: profile.height_cm || profile.height || null,
    notes: profile.notes || "",
    last_updated: pack.meta?.last_updated || pack.meta?.created_at || null,
  };

  const constraints = athlete?.constraints || {};

  const phases = Array.isArray(blueprint?.phases) ? blueprint.phases : [];
  const macrocycle = phases.map((ph, i) => {
    const wt = ph.weekly_targets || {};
    return {
      phase_id: ph.phase_id,
      ftp_target_W: ph.ftp_target_W,
      target_weight_kg: ph.target_weight_kg,
      name: ph.label || ph.name || `Phase ${i + 1}`,
      start_date: ph.start_date,
      end_date: ph.end_date,
      focus: Array.isArray(ph.focus) ? ph.focus : [],
      weekly_structure: {
        gym_sessions_per_week: wt.gym_sessions ?? null,
        rides_per_week_target: wt.rides_target ?? null,
        rides_per_week_optional_extra: wt.rides_optional ?? null,
        comment: String(ph.comment || ""),
      },
    };
  });

  // weekly templates per phase (v1-style keys)
  const weeklyTemplateByPhase = {};
  phases.forEach((ph, i) => {
    const key = `weekly_template_phase${i + 1}`;
    weeklyTemplateByPhase[key] = compileWeeklyTemplate(ph.weekly_template, idx);
  });

  // rulesets
  const progId = blueprint?.rules?.progression_ruleset_id;
  const deloadId = blueprint?.rules?.deload_ruleset_id;
  const progression_rules =
    (progId && pack.library?.progression_rulesets?.[progId]) || null;
  const deload_rules =
    (deloadId && pack.library?.deload_rulesets?.[deloadId]) || null;

  // measurement protocol
  const measId = plan?.params?.measurement_protocol_id;
  const measurement_protocol =
    (measId && pack.library?.measurement_protocols?.[measId]) || null;

  // nutrition (minimal defaults; you can expand this later in the JSON)
  const proteinMin = Number.isFinite(plan?.params?.protein_min_g)
    ? plan.params.protein_min_g
    : 160;
  const fatFloor = Number.isFinite(plan?.params?.fat_floor_g)
    ? plan.params.fat_floor_g
    : 60;

  const nutrition = {
    rules: {
      protein_rule: `>= ${proteinMin}g daily`,
      fat_floor_g: fatFloor,
      no_bananas: !!constraints?.nutrition?.no_bananas,
      macro_ampel_ruleset_id: plan?.params?.nutrition_ampel_ruleset_id || null,
    },
  };

  const rawOverrides = Array.isArray(plan?.overrides)
    ? plan.overrides
    : (plan?.overrides?.microcycle_overrides || plan?.overrides?.microcycles || []);

  const microcycle_overrides = rawOverrides.map((o) => ({
    ...o,
    suggested_week_compiled: o?.suggested_week
      ? compileWeeklyTemplate(o.suggested_week, idx)
      : null,
  }));

  const training = {
    macrocycle,
    ...weeklyTemplateByPhase,
    gym_session_templates: idx.gymSessionTemplatesMap,
    ride_session_templates: idx.rideSessionTemplatesMap,
    progression_rules: progression_rules || undefined,
    deload_rules: deload_rules || undefined,
    microcycle_overrides,
  };

  const compiled = {
    id: plan.plan_id,
    label: plan.label || plan.plan_id,
    description: plan.description || "",
    data: {
      meta,
      strategy: plan.strategy || "",
      blueprint_defaults: blueprint?.defaults || {},
      goals: plan.goals || {},
      constraints,
      training,
      nutrition,
      measurement_protocol,
      logging: plan.logging || {},
    },

    // keep some v2 ids for debugging
    plan_id: plan.plan_id,
    athlete_id: plan.athlete_id,
    blueprint_id: plan.blueprint_id,
    blueprint_label: blueprint?.label || null,
    source_type: "planpack_v2",
  };

  return compiled;
}

// ---------- extraction + normalization ----------
function extractPlansFromRoot(root, sourceName) {
  if (!root) return [];

  // PLAN v2 pack => wrap each plan with reference to pack
  if (isPlanpackV2(root) && Array.isArray(root.plans)) {
    return root.plans
      .filter((p) => p && p.plan_id) // only real plans
      .map((p) => ({ __pack: root, plan: p, __source: sourceName }));
  }

  // array of plans
  if (Array.isArray(root)) return root;

  // object containing plans array
  if (isObject(root) && Array.isArray(root.plans)) return root.plans;

  // single plan
  if (isObject(root)) return [root];

  return [];
}

function normalizePlanCandidate(candidate, sourceName) {
  // PLAN v2 wrapper?
  if (candidate && candidate.__pack && candidate.plan) {
    const pack = candidate.__pack;
    const p = candidate.plan;
    return compilePlanpackV2Plan(p, pack, sourceName);
  }

  const p = candidate && candidate.plan ? candidate.plan : candidate;
  if (!isObject(p)) return null;

  const id = p.id || p.plan_id || p.planId || p.key;
  if (!id) return null;

  // v1 plan.json style: already has data
  return {
    ...p,
    id: String(id),
    label: p.label || String(id),
    description: p.description || "",
  };
}

// ---------- public API ----------
let planVariantsCache = null;

function loadAllPlans() {
  if (!fs.existsSync(PLANS_DIR)) {
    console.warn("[plans] plans dir does not exist:", PLANS_DIR);
    planVariantsCache = {};
    return planVariantsCache;
  }

  const files = fs
    .readdirSync(PLANS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const variants = {};

  for (const file of files) {
    const full = path.join(PLANS_DIR, file);
    const root = safeReadJson(full);
    if (!root) continue;

    const candidates = extractPlansFromRoot(root, file);

    for (const cand of candidates) {
      const normalized = normalizePlanCandidate(cand, file);
      if (!normalized || !normalized.id) {
        // keep log, but do not crash
        if (cand && cand.plan && cand.plan.plan_id) {
          console.warn("[plans] normalize failed for plan_id:", cand.plan.plan_id, "in", file);
        } else {
          console.warn("[plans] skip plan without id:", file);
        }
        continue;
      }
      variants[normalized.id] = normalized;
    }
  }

  planVariantsCache = variants;
  return planVariantsCache;
}

function getPlanVariants() {
  if (!planVariantsCache) return loadAllPlans();
  return planVariantsCache;
}

function getPlanById(id) {
  const all = getPlanVariants();
  return all[String(id)] || null;
}

// ---------- per-user selection in DB ----------
const DEFAULT_PLAN_ID =
  process.env.METRICCORE_DEFAULT_PLAN_ID || process.env.DEFAULT_PLAN_ID || null;
// Neutral starter template for users without a selected or edited plan.
const TEMPLATE_PLAN_ID = "hybrid_gym-and-bike";

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

async function ensureUserSettingsTable(db) {
  await dbRun(
    db,
    `CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      plan_id TEXT,
      updated_at TEXT
    )`
  );
}

async function getUserSettings(db, userId) {
  await ensureUserSettingsTable(db);
  return dbGet(
    db,
    "SELECT user_id, plan_id, updated_at FROM user_settings WHERE user_id = ?",
    [userId]
  );
}

async function upsertUserPlan(db, userId, planId) {
  await ensureUserSettingsTable(db);
  await dbRun(
    db,
    `INSERT INTO user_settings (user_id, plan_id, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       plan_id = excluded.plan_id,
       updated_at = datetime('now')`,
    [userId, planId]
  );
  return { user_id: userId, plan_id: planId };
}

// Shared templates plus the user's own stored plans. An own plan wins over a template with the same id.
async function getAvailablePlans(db, userId) {
  const plans = new Map(Object.entries(getPlanVariants()));
  for (const plan of await loadStoredPlans(db, userId)) plans.set(plan.id, plan);
  return plans;
}

async function getUserPlanVariant(db, userId) {
  const settings = await getUserSettings(db, userId);
  const wantedId = settings?.plan_id || DEFAULT_PLAN_ID ||
    (await findEditedPlanId(db, userId)) || TEMPLATE_PLAN_ID;

  const variants = getPlanVariants();
  const selectedId = settings?.plan_id || null;
  let plan = wantedId
    ? await loadActive(db, userId, Object.hasOwn(variants, wantedId) ? variants[wantedId] : null, wantedId)
    : null;
  if (!plan) {
    const fallbackId = Object.keys(variants).sort()[0];
    plan = await loadActive(db, userId, variants[fallbackId], fallbackId);
  }
  return plan ? { ...plan, selectedId } : null;
}

// Unlike the normal plan reader, this never initializes a snapshot or schema.
async function getUserPlanVariantReadOnly(db, userId) {
  const tables = await new Promise((resolve, reject) => db.all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('user_settings', 'masterplan_versions')",
    (error, rows) => error ? reject(error) : resolve(new Set(rows.map((row) => row.name))),
  ));
  const settings = tables.has("user_settings")
    ? await dbGet(db, "SELECT plan_id FROM user_settings WHERE user_id = ?", [userId])
    : null;
  const edited = !settings?.plan_id && !DEFAULT_PLAN_ID && tables.has("masterplan_versions")
    ? await dbGet(db, `SELECT plan_id FROM masterplan_versions
        WHERE user_id = ? AND version > 1 ORDER BY created_at DESC LIMIT 1`, [userId])
    : null;
  const wantedId = settings?.plan_id || DEFAULT_PLAN_ID || edited?.plan_id || TEMPLATE_PLAN_ID;
  const variants = getPlanVariants();
  async function find(id) {
    if (!id) return null;
    const stored = tables.has("masterplan_versions")
      ? await dbGet(db, `SELECT snapshot, version, created_at FROM masterplan_versions
          WHERE user_id = ? AND plan_id = ? ORDER BY version DESC LIMIT 1`, [userId, id])
      : null;
    if (stored) return { ...JSON.parse(stored.snapshot), version: stored.version, created_at: stored.created_at };
    return Object.hasOwn(variants, id)
      ? { ...variants[id], version: null, created_at: null }
      : null;
  }
  return (await find(wantedId)) || (await find(Object.keys(variants).sort()[0]));
}


module.exports = {
  loadAllPlans,
  getPlanVariants,
  getAvailablePlans,
  getPlanById,
  getUserSettings,
  upsertUserPlan,
  getUserPlanVariant,
  getUserPlanVariantReadOnly,
};

const { promisify } = require("node:util");
const Ajv = require("ajv");

class PlanError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
function check(condition, code = "invalid_masterplan") {
  if (!condition) throw new PlanError(400, code);
}

const ajv = new Ajv({ ownProperties: true });
ajv.addFormat(
  "iso-day",
  (s) =>
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s,
);
const day = { type: "string", format: "iso-day" };
const object = { type: "object" };
const positive = { type: "number", exclusiveMinimum: 0 };
const phase = {
  type: "object",
  required: ["name", "start_date", "end_date"],
  properties: {
    name: { type: "string", minLength: 1 },
    phase_id: { type: "string", minLength: 1 },
    start_date: day,
    end_date: day,
    ftp_target_W: positive,
    target_weight_kg: positive,
    weekly_template: object,
    weekly_structure: object,
    focus: { type: "array", items: { type: "string" } },
  },
};
const validData = ajv.compile({
  type: "object",
  required: ["training", "goals"],
  properties: {
    strategy: { type: "string" },
    meta: object,
    constraints: object,
    logging: object,
    nutrition: { type: "object", properties: { rules: object } },
    goals: {
      type: "object",
      properties: {
        long_term_weight_goal_kg: positive,
        body_comp: { type: "object", properties: { target_weight_kg: positive } },
        milestones: {
          type: "array",
          items: { type: "object", required: ["date"], properties: { date: day, targets: object } },
        },
        performance: {
          type: "object",
          properties: {
            bike: {
              type: "object",
              properties: {
                ftp_target_W: positive,
                ftp_targets_W: { type: "object", additionalProperties: positive },
              },
            },
          },
        },
      },
    },
    training: {
      type: "object",
      required: ["macrocycle"],
      properties: {
        macrocycle: { type: "array", items: phase },
        microcycle_overrides: { type: "array", items: object },
        weekly_template_default: object,
      },
      patternProperties: { "^weekly_template_phase[0-9]+$": object },
    },
  },
});
const validWrite = ajv.compile({
  type: "object",
  additionalProperties: false,
  required: ["markdown", "plan_id", "expected_version"],
  properties: {
    markdown: { type: "string", minLength: 1, maxLength: 262144 },
    plan_id: { type: "string", minLength: 1, maxLength: 256 },
    version: { type: "integer", minimum: 2, maximum: 2147483647 },
    expected_version: { type: "integer", minimum: 1, maximum: 2147483646 },
  },
});

// Each fenced section replaces exactly one structured field. Omitted fields survive edits.
const fence = String.fromCharCode(96).repeat(3);
const marker = fence + "json metriccore:";
function validSection(name, data) {
  return (
    typeof name === "string" &&
    (/^(goals|meta|constraints|logging|nutrition|measurement_protocol|training|training\.macrocycle|training\.weekly_template_default|training\.weekly_template_phase[1-9]\d*)$/.test(
      name,
    ) ||
      (/^[a-z][a-z0-9_]*$/.test(name) && Object.hasOwn(data, name)))
  );
}
function render(data, section) {
  if (section === "strategy") return data.strategy ?? "";
  const keys = section ? [section] : Object.keys(data).filter((key) => key !== "strategy");
  const blocks = keys.map((key) => {
    check(validSection(key, data), "invalid_section");
    const value = key.startsWith("training.") ? data.training[key.slice(9)] : data[key];
    if (value === undefined) throw new PlanError(404, "section_not_found");
    return marker + key + "\n" + JSON.stringify(value, null, 2) + "\n" + fence;
  });
  return [!section && data.strategy, ...blocks].filter(Boolean).join("\n\n");
}

function edit(previous, markdown) {
  const data = structuredClone(previous);
  const seen = new Set(),
    prose = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith(marker)) {
      check(!line.trim().startsWith(marker), "invalid_section");
      prose.push(line);
      continue;
    }
    const key = line.slice(marker.length).trim();
    check(validSection(key, data) && key !== "strategy" && !seen.has(key), "invalid_section");
    seen.add(key);
    const end = lines.indexOf(fence, i + 1);
    check(end >= 0, "unclosed_section");
    let value;
    try {
      value = JSON.parse(lines.slice(i + 1, end).join("\n"));
    } catch {
      throw new PlanError(400, "invalid_section_json");
    }
    if (key.startsWith("training.")) data.training[key.slice(9)] = value;
    else data[key] = value;
    i = end;
  }
  const strategy = prose.join("\n").trim();
  check(strategy || seen.size);
  if (strategy) data.strategy = strategy;
  check(
    !seen.has("training") || ![...seen].some((k) => k.startsWith("training.")),
    "conflicting_sections",
  );
  check(validData(data), "invalid_plan_data");
  const ids = new Set();
  let last = "";
  for (const p of data.training.macrocycle) {
    check(last < p.start_date && p.start_date <= p.end_date, "invalid_phase_dates");
    last = p.end_date;
    if (p.phase_id) {
      check(!ids.has(p.phase_id), "duplicate_phase_id");
      ids.add(p.phase_id);
    }
  }
  check(render(data).length <= 262144, "masterplan_too_large");
  return data;
}

const run = (db, sql, args = []) => promisify(db.all.bind(db))(sql, args);
const currentSQL =
  "SELECT version, created_at, snapshot FROM masterplan_versions WHERE user_id=? AND plan_id=? ORDER BY version DESC LIMIT 1";
const initialized = new WeakMap();
async function ensureVersionsTable(db) {
  if (!initialized.has(db)) {
    initialized.set(
      db,
      run(
        db,
        `CREATE TABLE IF NOT EXISTS masterplan_versions(
      user_id TEXT NOT NULL, plan_id TEXT NOT NULL, version INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      snapshot TEXT NOT NULL, PRIMARY KEY(user_id,plan_id,version))`,
      ).catch((error) => {
        initialized.delete(db);
        throw error;
      }),
    );
  }
  await initialized.get(db);
}
// Users who edited a plan without ever selecting one must keep it when the default changes.
async function findEditedPlanId(db, userId) {
  await ensureVersionsTable(db);
  const [row] = await run(
    db,
    "SELECT plan_id FROM masterplan_versions WHERE user_id=? AND version>1 ORDER BY created_at DESC LIMIT 1",
    [userId],
  );
  return row?.plan_id ?? null;
}
// Latest revision of every plan stored for this user.
async function loadStoredPlans(db, userId) {
  await ensureVersionsTable(db);
  const rows = await run(
    db,
    `SELECT snapshot FROM masterplan_versions AS current WHERE user_id=? AND version=
      (SELECT MAX(version) FROM masterplan_versions WHERE user_id=current.user_id AND plan_id=current.plan_id)
      ORDER BY plan_id`,
    [userId],
  );
  return rows.map((row) => JSON.parse(row.snapshot));
}
async function loadActive(db, userId, variant, planId) {
  await ensureVersionsTable(db);
  if (!planId) return null;
  const args = [userId, planId];
  let [row] = await run(db, currentSQL, args);
  if (!row && variant) {
    await run(
      db,
      "INSERT OR IGNORE INTO masterplan_versions(user_id,plan_id,version,snapshot) VALUES(?,?,1,?)",
      [...args, JSON.stringify(variant)],
    );
    [row] = await run(db, currentSQL, args);
  }
  return row
    ? { ...JSON.parse(row.snapshot), version: row.version, created_at: row.created_at }
    : null;
}

function view(plan, section) {
  return {
    plan_id: plan.id,
    label: plan.label,
    version: plan.version,
    created_at: plan.created_at,
    sections: [
      "strategy",
      ...Object.keys(plan.data).filter((k) => k !== "strategy"),
      "training.macrocycle",
    ],
    markdown: render(plan.data, section),
  };
}
async function read(db, userId, plan, query) {
  if (query.version === undefined) return view(plan, query.section);
  check(
    typeof query.version === "string" && /^[1-9]\d{0,9}$/.test(query.version),
    "invalid_version",
  );
  const [row] = await run(
    db,
    "SELECT snapshot,version,created_at FROM masterplan_versions WHERE user_id=? AND plan_id=? AND version=?",
    [userId, plan.id, Number(query.version)],
  );
  if (!row) throw new PlanError(404, "version_not_found");
  return view(
    { ...JSON.parse(row.snapshot), version: row.version, created_at: row.created_at },
    query.section,
  );
}
async function history(db, userId, plan, query) {
  const { limit = "30", offset = "0" } = query;
  check(
    typeof limit === "string" &&
      /^[1-9]\d{0,2}$/.test(limit) &&
      Number(limit) <= 100 &&
      typeof offset === "string" &&
      /^\d{1,9}$/.test(offset),
    "invalid_pagination",
  );
  const items = await run(
    db,
    "SELECT version,created_at FROM masterplan_versions WHERE user_id=? AND plan_id=? ORDER BY version DESC LIMIT ? OFFSET ?",
    [userId, plan.id, Number(limit), Number(offset)],
  );
  return { plan_id: plan.id, version: plan.version, items };
}
async function save(db, userId, plan, input) {
  check(validWrite(input));
  if (plan.id !== input.plan_id || plan.version !== input.expected_version)
    throw new PlanError(409, "version_conflict");
  const version = plan.version + 1;
  check(input.version === undefined || input.version === version, "invalid_next_version");
  const data = edit(plan.data, input.markdown);
  const snapshot = { ...plan, data };
  delete snapshot.version;
  delete snapshot.created_at;
  delete snapshot.selectedId;
  // One conditional insert guards both competing writers and a changed plan selection.
  const [row] = await run(
    db,
    `INSERT INTO masterplan_versions(user_id,plan_id,version,snapshot)
 SELECT ?,?,?,? WHERE (SELECT MAX(version) FROM masterplan_versions WHERE user_id=? AND plan_id=?)=?
 AND (SELECT NULLIF(plan_id, '') FROM user_settings WHERE user_id=?) IS ?
 RETURNING plan_id,version,created_at`,
    [
      userId,
      plan.id,
      version,
      JSON.stringify(snapshot),
      userId,
      plan.id,
      input.expected_version,
      userId,
      plan.selectedId,
    ],
  );
  if (!row) throw new PlanError(409, "version_conflict");
  return row;
}
module.exports = { loadActive, findEditedPlanId, loadStoredPlans, read, history, save, PlanError };

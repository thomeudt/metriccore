const { validDate } = require("./isoDate");
const { promisify } = require("node:util");

function getCutover(env = process.env) {
  const date = env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  if (date === undefined || date === "") return null;
  if (!validDate(date)) {
    const error = new Error("Session v2 cutover requires a valid date.");
    error.status = 503;
    error.code = "SESSION_CUTOVER_UNAVAILABLE";
    throw error;
  }
  return date;
}

async function initializePolicy(db) {
  const run = promisify(db.run.bind(db));
  const get = promisify(db.get.bind(db));
  const policyTable = await get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_installation_policy'");
  if (policyTable && await get("SELECT 1 FROM session_installation_policy WHERE id = 1")) return;
  await run(`CREATE TABLE IF NOT EXISTS actuals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, data TEXT NOT NULL, user_id TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS session_installation_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1), default_format TEXT NOT NULL CHECK (default_format IN ('v1', 'v2'))
  )`);
  const existing = await get("SELECT default_format FROM session_installation_policy WHERE id = 1");
  if (!existing) {
    const actual = await get("SELECT 1 FROM actuals LIMIT 1");
    const plansTable = await get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daily_plans'");
    const plan = plansTable && await get("SELECT 1 FROM daily_plans LIMIT 1");
    await run("INSERT OR IGNORE INTO session_installation_policy (id, default_format) VALUES (1, ?)",
      [actual || plan ? "v1" : "v2"]);
  }
}

async function getPolicy(db) {
  await initializePolicy(db);
  const get = promisify(db.get.bind(db));
  const row = await get("SELECT default_format FROM session_installation_policy WHERE id = 1");
  if (!row || !["v1", "v2"].includes(row.default_format)) {
    const error = new Error("Session installation policy is unavailable.");
    error.status = 503;
    throw error;
  }
  return { cutover_date: getCutover(), default_format: row.default_format };
}

async function assertNewDayFormat(db, date, format) {
  const policy = await getPolicy(db);
  if (format === "legacy" && policy.default_format === "v1" && policy.cutover_date === null) return;
  if (!validDate(date)) {
    const error = new Error("A valid training date is required.");
    error.status = 400;
    throw error;
  }
  const expected = policy.default_format === "v2" || (policy.cutover_date && date >= policy.cutover_date)
    ? "v2" : "legacy";
  if (format !== expected) {
    const error = new Error(expected === "v2"
      ? "This training date requires session v2. Update the client before creating the day."
      : "This training date requires the legacy format.");
    error.status = 409;
    error.code = expected === "v2" ? "SESSION_V2_REQUIRED" : "SESSION_V1_REQUIRED";
    throw error;
  }
}

function assertLegacyCutoverWrite(date) {
  const cutover = getCutover();
  if (cutover && !validDate(date)) {
    const error = new Error("A valid training date is required.");
    error.status = 400;
    throw error;
  }
  if (cutover && date >= cutover) {
    const error = new Error("Legacy writes are blocked on or after the v2 cutover. Existing legacy days are read-only and cannot be converted.");
    error.status = 409;
    error.code = "SESSION_V2_REQUIRED";
    throw error;
  }
}

module.exports = { getPolicy, initializePolicy, assertNewDayFormat, assertLegacyCutoverWrite };

const versions = { plan: "DAY_PLAN v2", actual: "DAILY_ACTUALS v2" };
const tables = { plan: "daily_plans", actual: "actuals" };

function upgradeRequired() {
  const error = new Error("Session v2 data exists in this range; upgrade is required.");
  error.status = 409;
  error.code = "SESSION_V2_UPGRADE_REQUIRED";
  return error;
}

function assertLegacyDocument(document) {
  if (isVersionedDocument(document)) throw upgradeRequired();
}

function isVersionedDocument(document) {
  return Object.values(versions).includes(document?.version);
}

async function assertNoMisfiled(db, all, userId, kind, from, to) {
  const table = tables[kind];
  if (!table) throw new TypeError("Unknown session kind.");
  const [present] = await all(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table]);
  if (!present) return;
  const range = `${from ? " AND date >= ?" : ""}${to ? " AND date <= ?" : ""}`;
  const [misfiled] = await all(db, `SELECT 1 FROM ${table} WHERE user_id = ?${range}
    AND CASE WHEN json_valid(data) THEN json_extract(data, '$.version') END IN (?, ?) LIMIT 1`,
  [userId, ...(from ? [from] : []), ...(to ? [to] : []), ...Object.values(versions)]);
  if (misfiled) throw upgradeRequired();
}

module.exports = { upgradeRequired, isVersionedDocument, assertLegacyDocument, assertNoMisfiled };

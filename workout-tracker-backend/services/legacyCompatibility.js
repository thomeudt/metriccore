const { all, transaction } = require("./dailyPlanStore");
const { upgradeRequired, assertNoMisfiled } = require("./sessionVersionGuard");

async function assertLegacyReadable(conn, userId, kinds, from, to) {
  const [table] = await all(conn, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
  if (table) {
    const placeholders = kinds.map(() => "?").join(", ");
    const conditions = [
      "user_id = ?",
      `kind IN (${placeholders})`,
      ...(from ? ["date >= ?"] : []),
      ...(to ? ["date <= ?"] : []),
    ];
    const params = [userId, ...kinds, ...(from ? [from] : []), ...(to ? [to] : [])];
    if ((await all(conn, `SELECT 1 FROM session_v2_days WHERE ${conditions.join(" AND ")} LIMIT 1`, params)).length) {
      throw upgradeRequired();
    }
  }
  for (const kind of kinds) await assertNoMisfiled(conn, all, userId, kind, from, to);
}

function withLegacySnapshot(db, userId, kinds, from, to, read) {
  return transaction(db, async (conn) => {
    await assertLegacyReadable(conn, userId, kinds, from, to);
    return read(conn);
  }, "DEFERRED");
}

function asUpgradeError(error) {
  if (error?.code !== "SQLITE_CONSTRAINT") return error;
  if (error.message.includes("SESSION_V2_LEGACY_WRITES_BLOCKED")) {
    const blocked = new Error("Legacy plan and actuals writes are blocked for maintenance.");
    blocked.status = 503;
    blocked.code = "SESSION_V2_LEGACY_WRITES_BLOCKED";
    return blocked;
  }
  return error.message.includes("SESSION_V2_UPGRADE_REQUIRED") ? upgradeRequired() : error;
}

module.exports = { assertLegacyReadable, withLegacySnapshot, asUpgradeError };

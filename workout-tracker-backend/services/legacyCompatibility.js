const { all, transaction } = require("./dailyPlanStore");

function upgradeRequired() {
  const error = new Error("Session v2 data exists in this range; upgrade is required.");
  error.status = 409;
  error.code = "SESSION_V2_UPGRADE_REQUIRED";
  return error;
}

async function assertLegacyReadable(conn, userId, kinds, from, to) {
  const [table] = await all(conn, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
  if (!table) return;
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

function withLegacySnapshot(db, userId, kinds, from, to, read) {
  return transaction(db, async (conn) => {
    await assertLegacyReadable(conn, userId, kinds, from, to);
    return read(conn);
  }, "DEFERRED");
}

function asUpgradeError(error) {
  return error?.code === "SQLITE_CONSTRAINT" && error.message.includes("SESSION_V2_UPGRADE_REQUIRED")
    ? upgradeRequired() : error;
}

module.exports = { assertLegacyReadable, withLegacySnapshot, asUpgradeError };

const { all, transaction } = require("./dailyPlanStore");
const { assertLegacyDocument } = require("./sessionVersionGuard");
const { validateSessionDay } = require("../schemas/sessionV2");

async function readMixedActuals(db, userId, from, to, { latestOnly = false } = {}) {
  return transaction(db, async (conn) => {
    const range = `${from ? " AND date >= ?" : ""}${to ? " AND date <= ?" : ""}`;
    const params = [userId, ...(from ? [from] : []), ...(to ? [to] : [])];
    const tail = latestOnly ? " ORDER BY date DESC LIMIT 2" : "";
    const legacy = await all(conn, `SELECT date, data FROM actuals WHERE user_id = ?${range}${tail}`, params);
    const [table] = await all(conn, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_v2_days'");
    const v2 = table ? await all(conn,
      `SELECT date, data FROM session_v2_days WHERE user_id = ?${range} AND kind = 'actual'${tail}`, params) : [];
    const dates = new Set();
    let rows = [...legacy.map((row) => ({ ...row, source: "legacy" })),
      ...v2.map((row) => ({ ...row, source: "v2" }))];
    if (latestOnly && rows.length) {
      const latest = rows.reduce((max, row) => row.date > max ? row.date : max, rows[0].date);
      rows = rows.filter((row) => row.date === latest);
    }
    return rows.map((row) => {
      if (dates.has(row.date)) {
        const error = new Error(`Mehrere Ist-Tage für ${row.date}; eine eindeutige Auswertung ist nicht möglich.`);
        error.status = 409;
        error.code = "AMBIGUOUS_ACTUALS_DATE";
        throw error;
      }
      dates.add(row.date);
      const data = JSON.parse(row.data);
      if (row.source === "legacy") assertLegacyDocument(data);
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          (data.date !== undefined && data.date !== row.date) ||
          (row.source === "v2" && !validateSessionDay("actual", data))) {
        throw new Error("Stored actuals contain invalid or inconsistent data.");
      }
      return { date: row.date, source: row.source, data };
    }).sort((a, b) => a.date.localeCompare(b.date));
  }, "DEFERRED");
}

function measuredNumber(value) {
  if ((typeof value !== "number" && typeof value !== "string") ||
      (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

module.exports = { readMixedActuals, measuredNumber };

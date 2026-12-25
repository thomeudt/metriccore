const express = require("express");
const { requireUser } = require("../config/auth");
const { withLegacySnapshot } = require("../services/legacyCompatibility");
const { all } = require("../services/dailyPlanStore");
const { readMixedActuals, measuredNumber } = require("../services/mixedActuals");

function createStatsRouter(db) {
    const router = express.Router();

    // Gewichtsdaten-Serie abrufen
    router.get("/api/weight/series", async (req, res) => {
        const user = await requireUser(req, res);
        if (!user) return;
        const { userId } = user;

        const end = String(req.query.end || "").trim();
        const daysRaw = String(req.query.days || "30").trim().toLowerCase();

        if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) {
            return res.status(400).json({ error: "end must be YYYY-MM-DD" });
        }

        function isoAddDaysUtc(isoDate, deltaDays) {
            const [y, m, d] = String(isoDate).split("-").map(Number);
            const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
            dt.setUTCDate(dt.getUTCDate() + deltaDays);
            const yy = dt.getUTCFullYear();
            const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
            const dd = String(dt.getUTCDate()).padStart(2, "0");
            return `${yy}-${mm}-${dd}`;
        }

        const isAll = daysRaw === "all" || daysRaw === "0";

        let days = 30;
        if (!isAll) {
            const parsed = parseInt(daysRaw, 10);
            days = Math.min(Math.max(Number.isFinite(parsed) ? parsed : 30, 7), 180);
        }

        const start = isAll ? null : isoAddDaysUtc(end, -(days - 1));

        const sql = isAll
            ? "SELECT date, data FROM actuals WHERE user_id = ? AND date <= ? ORDER BY date ASC"
            : "SELECT date, data FROM actuals WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC";

        const params = isAll ? [userId, end] : [userId, start, end];

        try {
            if (req.query.include_sessions_v2 === "1") {
                const rows = await readMixedActuals(db, userId, start, end);
                const points = rows.flatMap((row) => {
                    const raw = row.source === "v2" ? row.data.observations?.morning_weight_kg : row.data.morning_weight_kg;
                    const weight = row.source === "v2" && typeof raw !== "number" ? null : measuredNumber(raw);
                    return weight !== null && weight > 0 ? [{ date: row.date, weight_kg: weight }] : [];
                });
                return res.json({
                    range: { start: isAll ? (points[0]?.date || rows[0]?.date || null) : start, end, days: isAll ? "all" : days },
                    count: points.length,
                    points,
                });
            }
            const rows = await withLegacySnapshot(db, userId, ["actual"], start, end,
                (conn) => all(conn, sql, params));
            const points = (rows || [])
                .map((row) => {
                    let data;
                    try {
                        data = JSON.parse(row.data);
                    } catch (e) {
                        data = {};
                    }
                    const w = Number(data?.morning_weight_kg);
                    if (!Number.isFinite(w) || w <= 0) return null;
                    return { date: row.date, weight_kg: w };
                })
                .filter(Boolean);
            const effectiveStart = isAll
                ? (points[0]?.date || (rows && rows[0] && rows[0].date) || null)
                : start;
            return res.json({
                range: { start: effectiveStart, end, days: isAll ? "all" : days },
                count: points.length,
                points
            });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ error: error.message, code: error.code });
            console.error("DB-Fehler in /api/weight/series:", error.message);
            return res.status(500).json({ error: "Could not load weight series." });
        }
    });

    return router;
}

module.exports = createStatsRouter;

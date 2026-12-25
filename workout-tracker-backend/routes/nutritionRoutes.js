// ROUTE: Nutrition Summary (today + 7-day rolling avg) - user scoped, callback style
const express = require("express");
const { estimateNutritionTotalsLLM } = require("../nutrition/nutritionEstimateLLM");
const { allowAiRequest } = require("../services/aiRequestLimit");
const { requireUser } = require("../config/auth");
const { withLegacySnapshot } = require("../services/legacyCompatibility");
const { all } = require("../services/dailyPlanStore");
const { readMixedActuals, measuredNumber } = require("../services/mixedActuals");
const DEFAULT_MACRO_TARGETS = {
    protein_g: 160,
    carbs_g: 250,
    fat_g: 70
};


function createNutritionRouter(db) {

    function isoAddDaysUtc(isoDate, deltaDays) {
        const [y, m, d] = String(isoDate).split("-").map(Number);
        const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
        dt.setUTCDate(dt.getUTCDate() + deltaDays);
        const yy = dt.getUTCFullYear();
        const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
        const dd = String(dt.getUTCDate()).padStart(2, "0");
        return `${yy}-${mm}-${dd}`;
    }

    function safeParseActualsData(row) {
        let data;
        try {
            data = JSON.parse(row.data);
        } catch (e) {
            console.warn("Konnte actuals.data nicht parsen, id:", row.id, e);
            data = {};
        }
        return data || {};
    }

    function getNutritionTotals(data) {
        const n = data?.nutrition || {};
        const P = Number(n.totals_P_g) || 0;
        const C = Number(n.totals_C_g) || 0;
        const F = Number(n.totals_F_g) || 0;

        let kcal = Number(n.totals_kcal);
        if (!Number.isFinite(kcal)) {
            kcal = Math.round(P * 4 + C * 4 + F * 9);
        }

        return { P, C, F, kcal };
    }

    function classifyMacro(kind, value, target) {
        // klare Linie: Protein ist Gatekeeper
        if (kind === "protein") {
            if (value >= target) return "green";
            if (value >= target * 0.9) return "yellow";
            return "red";
        }

        // carbs/fat: toleranzband um target (MVP)
        const ratio = target > 0 ? value / target : 0;
        const diff = Math.abs(1 - ratio);
        if (diff <= 0.10) return "green";
        if (diff <= 0.20) return "yellow";
        return "red";
    }

    function mixedNutritionSummary(rows, date, startDate) {
            const keys = { P: "totals_P_g", C: "totals_C_g", F: "totals_F_g", kcal: "totals_kcal" };
            const totals = (row) => {
                const result = Object.fromEntries(Object.entries(keys).map(([key, field]) =>
                    {
                        const raw = row.data?.nutrition?.[field];
                        const value = row.source === "v2" && typeof raw !== "number" ? null : measuredNumber(raw);
                        return [key, row.source === "legacy" && value === 0 ? null : value];
                    }));
                if (result.kcal === null && ["P", "C", "F"].every((key) => result[key] !== null)) {
                    result.kcal = Math.round(result.P * 4 + result.C * 4 + result.F * 9);
                }
                return result;
            };
            const days = rows.map((row) => ({ date: row.date, ...totals(row) }));
            const today = days.find((day) => day.date === date) || { P: null, C: null, F: null, kcal: null };
            const counts = {};
            const averages = {};
            for (const key of Object.keys(keys)) {
                const values = days.map((day) => day[key]).filter((value) => value !== null);
                counts[key] = values.length;
                averages[key] = values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
            }
            const targets = { ...DEFAULT_MACRO_TARGETS };
            const status = (values) => Object.fromEntries([
                ["protein", "P", targets.protein_g], ["carbs", "C", targets.carbs_g], ["fat", "F", targets.fat_g],
            ].map(([kind, key, target]) => [kind, values[key] === null ? null : classifyMacro(kind, values[key], target)]));
            return {
                date,
                targets: { ...targets, kcal: Math.round(targets.protein_g * 4 + targets.carbs_g * 4 + targets.fat_g * 9) },
                today: { P: today.P, C: today.C, F: today.F, kcal: today.kcal },
                week_avg: { ...averages, days_count: days.filter((day) => Object.keys(keys).some((key) => day[key] !== null)).length,
                    counts, range: { start: startDate, end: date } },
                status: { today: status(today), week_avg: status(averages) },
            };
    }

    const router = express.Router();

    router.get("/api/nutrition/estimate/config", async (req, res) => {
        const user = await requireUser(req, res);
        if (!user) return;
        res.set("Cache-Control", "no-store").json({
            available: Boolean(process.env.OPENAI_API_KEY?.trim()),
        });
    });

    router.get("/api/nutrition/summary", async (req, res) => {
        const user = await requireUser(req, res);
        if (!user) return;
        const { userId } = user;

        const date = String(req.query.date || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return res.status(400).json({ error: "date must be YYYY-MM-DD" });
        }

        const startDate = isoAddDaysUtc(date, -6);

        try {
            if (req.query.include_sessions_v2 === "1") {
                const rows = await readMixedActuals(db, userId, startDate, date);
                return res.json(mixedNutritionSummary(rows, date, startDate));
            }
            const rows = await withLegacySnapshot(db, userId, ["actual"], startDate, date,
                (conn) => all(conn,
                    "SELECT id, date, data FROM actuals WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC",
                    [userId, startDate, date]));

            const targets = { ...DEFAULT_MACRO_TARGETS };
            const targetKcal = Math.round(
                targets.protein_g * 4 + targets.carbs_g * 4 + targets.fat_g * 9
            );

            // Map by date for easy lookup
            const byDate = new Map();
            for (const row of rows || []) {
                const data = safeParseActualsData(row);
                byDate.set(row.date, getNutritionTotals(data));
            }

            const today = byDate.get(date) || { P: 0, C: 0, F: 0, kcal: 0 };

            // Rolling window: average over *logged* days in the 7-day range (not forced zeros)
            const days = [];
            for (const row of rows || []) {
                const data = safeParseActualsData(row);
                const t = getNutritionTotals(data);
                const hasAny = (t.P + t.C + t.F) > 0;
                if (hasAny) days.push({ date: row.date, ...t });
            }

            const count = days.length;
            const denom = count > 0 ? count : 1;

            const sum = days.reduce(
                (acc, x) => {
                    acc.P += x.P;
                    acc.C += x.C;
                    acc.F += x.F;
                    acc.kcal += x.kcal;
                    return acc;
                },
                { P: 0, C: 0, F: 0, kcal: 0 }
            );

            const week_avg = {
                P: Math.round(sum.P / denom),
                C: Math.round(sum.C / denom),
                F: Math.round(sum.F / denom),
                kcal: Math.round(sum.kcal / denom),
                days_count: count,
                range: { start: startDate, end: date }
            };

            const status_today = {
                protein: classifyMacro("protein", today.P, targets.protein_g),
                carbs: classifyMacro("carbs", today.C, targets.carbs_g),
                fat: classifyMacro("fat", today.F, targets.fat_g)
            };

            const status_week = {
                protein: classifyMacro("protein", week_avg.P, targets.protein_g),
                carbs: classifyMacro("carbs", week_avg.C, targets.carbs_g),
                fat: classifyMacro("fat", week_avg.F, targets.fat_g)
            };

            return res.json({
                date,
                targets: { ...targets, kcal: targetKcal },
                today,
                week_avg,
                status: { today: status_today, week_avg: status_week }
            });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ error: error.message, code: error.code });
            console.error("DB-Fehler in /api/nutrition/summary:", error.message);
            return res.status(500).json({ error: "Could not load nutrition summary." });
        }
    });

    // ROUTE: Nutrition-Schätzung via LLM
    router.post("/api/nutrition/estimate", async (req, res) => {
        const user = await requireUser(req, res);
        if (!user) return;

        const nutrition = req.body?.nutrition || {};
        const breakfast_desc = nutrition.breakfast_desc ?? req.body?.breakfast_desc ?? "";
        const lunch_desc = nutrition.lunch_desc ?? req.body?.lunch_desc ?? "";
        const dinner_desc = nutrition.dinner_desc ?? req.body?.dinner_desc ?? "";
        const snacks_desc = nutrition.snacks_desc ?? req.body?.snacks_desc ?? "";

        const descriptions = [breakfast_desc, lunch_desc, dinner_desc, snacks_desc];
        if (descriptions.some((value) => typeof value !== "string" || value.length > 4000)) {
            return res.status(400).json({ error: "Meal descriptions must contain at most 4000 characters each." });
        }
        if (!descriptions.some((value) => value.trim())) {
            return res.status(400).json({ error: "Keine Meal-Descriptions vorhanden." });
        }

        if (!allowAiRequest(user.userId, res)) return;

        if (!process.env.OPENAI_API_KEY?.trim()) {
            return res.status(503).json({ error: "Nutrition estimation is unavailable: OpenAI API key is not configured." });
        }

        try {
            const estimate = await estimateNutritionTotalsLLM({
                breakfast_desc,
                lunch_desc,
                dinner_desc,
                snacks_desc
            });
            return res.json({ estimate });
        } catch (e) {
            console.error("LLM nutrition estimate failed:", e);
            return res.status(500).json({ error: "Makro-Schaetzung fehlgeschlagen." });
        }
    });
    return router;
}

module.exports = createNutritionRouter;

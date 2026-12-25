// ROUTE: Nutrition Summary (today + 7-day rolling avg) - user scoped, callback style
const express = require("express");
const { estimateNutritionTotalsLLM } = require("../nutrition/nutritionEstimateLLM");
const { allowAiRequest } = require("../services/aiRequestLimit");
const { requireUser } = require("../config/auth");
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

        db.serialize(() => {
            db.all(
                "SELECT id, date, data FROM actuals WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date DESC",
                [userId, startDate, date],
                (err, rows) => {
                    if (err) {
                        console.error("DB-Fehler in /api/nutrition/summary:", err.message);
                        return res.status(500).json({ error: err.message });
                    }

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
                }
            );
        });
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

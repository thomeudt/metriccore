const express = require("express");
const { requireUser } = require("../config/auth.js");
const { photoContentPath } = require("./photosRoutes");
const createRateLimiter = require("../services/rateLimiter");

module.exports = function createCheckinRouter(db) {
  const router = express.Router();
  router.use("/api/checkin", createRateLimiter({ limit: 120 }));

  router.get("/api/checkin/status", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const user = await requireUser(req, res);
    if (!user) return;
    const date = String((req.query?.date || req.body?.date || "")).trim();
    if (!date) return res.status(400).json({ error: "date is required (YYYY-MM-DD)" });
    const { userId } = user;
    db.get(
      "SELECT date FROM measurements WHERE user_id = ? ORDER BY date DESC LIMIT 1",
      [userId],
      (errLast, lastRow) => {
        if (errLast) return res.status(500).json({ error: errLast.message });
        db.get(
          "SELECT weight_kg, waist_narrow_cm, navel_cm FROM measurements WHERE user_id = ? AND date = ?",
          [userId, date],
          (errM, mRow) => {
            if (errM) return res.status(500).json({ error: errM.message });
            db.all(
              "SELECT id, kind FROM photos WHERE user_id = ? AND date = ? ORDER BY kind ASC",
              [userId, date],
              (errP, pRows) => {
                if (errP) return res.status(500).json({ error: errP.message });
                const have = { front: false, side: false, back: false, lat: false };
                (pRows || []).forEach((p) => {
                  if (p?.kind && Object.prototype.hasOwnProperty.call(have, p.kind)) have[p.kind] = true;
                });
                return res.json({
                  date,
                  last_measurement_date: lastRow?.date || null,
                  measurements: {
                    exists: !!mRow,
                    summary: mRow ? {
                      weight_kg: mRow.weight_kg ?? null,
                      waist_narrow_cm: mRow.waist_narrow_cm ?? null,
                      navel_cm: mRow.navel_cm ?? null,
                    } : null,
                  },
                  photos: {
                    have,
                    count: (pRows || []).length,
                    items: (pRows || []).map(({ id, kind }) => ({ kind, path: photoContentPath(id) })),
                  },
                });
              },
            );
          },
        );
      },
    );
  });
  return router;
};

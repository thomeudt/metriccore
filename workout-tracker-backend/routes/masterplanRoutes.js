const express = require("express");
const { requireUser } = require("../config/auth");
const { getUserPlanVariant } = require("../config/plans");
const { read, history, save, PlanError } = require("../services/masterplan");

module.exports = function createMasterplanRouter(db) {
  const router = express.Router();
  const handle = (action) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const user = await requireUser(req, res);
      if (!user) return;
      const plan = await getUserPlanVariant(db, user.userId);
      if (!plan) return res.status(404).json({ error: "no_plan_selected" });
      const result = await action(
        db,
        user.userId,
        plan,
        req.method === "PUT" ? req.body : req.query,
      );
      res.json(result);
    } catch (error) {
      if (error instanceof PlanError)
        return res.status(error.status).json({ error: error.message });
      res.status(500).json({ error: "masterplan_unavailable" });
    }
  };
  router.get("/", handle(read));
  router.get("/history", handle(history));
  router.put("/", handle(save));
  return router;
};

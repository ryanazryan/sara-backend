import { Router } from "express";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { dashboardOverview } from "../controllers/dashboard.controller.js";
const router=Router();
router.use(requireAuth);
router.get("/overview",dashboardOverview);
export default router;

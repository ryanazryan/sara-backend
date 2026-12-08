import { Router } from "express";
import { getLegal } from "../controllers/legal-consent.controller.js";
import { healthCheck, readinessCheck } from "../controllers/health.controller.js";

const router = Router();

router.get("/health", healthCheck);
router.get("/ready", readinessCheck);
router.get("/legal", getLegal);

export default router;

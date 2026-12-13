import { Router } from "express";
import healthRoutes from "./health.routes.js";
import apiIndexRoutes from "./api-index.routes.js";
import authRoutes from "./auth.routes.js";
import kegiatanRoutes from "./kegiatan.routes.js";
import aktivitasRoutes from "./aktivitas.routes.js";
import scheduleRoutes from "./schedule.routes.js";
import historyRoutes from "./history.routes.js";
import reminderRoutes from "./reminder.routes.js";
import deviceRoutes from "./device.routes.js";
import notificationRoutes from "./notification.routes.js";
import nlpRoutes from "./nlp.routes.js";
import conversationV2Routes from "./conversation-v2.routes.js";
import smartRoutes from "./smart.routes.js";
import dashboardRoutes from "./dashboard.routes.js";

const router = Router();

router.use("/api", apiIndexRoutes);
router.use("/api", healthRoutes);
router.use("/api/auth", authRoutes);
router.use("/api/kegiatan", kegiatanRoutes);
router.use("/api/aktivitas", aktivitasRoutes);
router.use("/api/schedule", scheduleRoutes);
router.use("/api/history", historyRoutes);
router.use("/api/reminders", reminderRoutes);
router.use("/api/devices", deviceRoutes);
router.use("/api/notifications", notificationRoutes);
router.use("/api/ai", nlpRoutes);
router.use("/api/v2/ai", conversationV2Routes);
router.use("/api/assistant", smartRoutes);
router.use("/api/dashboard", dashboardRoutes);

export default router;

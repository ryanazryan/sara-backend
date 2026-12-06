import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { login, me, register, resendOtp, verifyEmail } from "../controllers/auth.controller.js";
import { forgotPassword, verifyResetOtp, resetPassword, changePassword } from "../controllers/password-recovery.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { updateProfile, readPhotoBody, uploadProfilePhoto, readProfilePhoto, deleteProfilePhoto } from "../controllers/profile.controller.js";

const router = Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Try again later." },
});

router.post("/register", authLimiter, register);
router.post("/login", authLimiter, login);
router.post("/verify-email", authLimiter, verifyEmail);
router.post("/resend-otp", authLimiter, resendOtp);
router.post("/forgot-password", authLimiter, forgotPassword);
router.post("/verify-reset-otp", authLimiter, verifyResetOtp);
router.post("/reset-password", authLimiter, resetPassword);
router.post("/change-password", requireAuth, authLimiter, changePassword);
router.get("/me", requireAuth, me);
const profileWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many profile changes. Try again later." },
});
router.patch("/me", requireAuth, profileWriteLimiter, updateProfile);
router.put("/me/photo", requireAuth, profileWriteLimiter, readPhotoBody, uploadProfilePhoto);
router.get("/me/photo", requireAuth, readProfilePhoto);
router.delete("/me/photo", requireAuth, profileWriteLimiter, deleteProfilePhoto);

export default router;

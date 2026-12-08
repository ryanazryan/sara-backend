import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { accountAuthLimiter } from "../middlewares/auth-rate-limit.middleware.js";
import { login, me, register, resendOtp, verifyEmail } from "../controllers/auth.controller.js";
import { forgotPassword, verifyResetOtp, resetPassword, changePassword } from "../controllers/password-recovery.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { refreshSession, readSessions, logout, logoutAll, deleteSession } from "../controllers/session.controller.js";
import { updateProfile, readPhotoBody, uploadProfilePhoto, readProfilePhoto, deleteProfilePhoto } from "../controllers/profile.controller.js";

import { getConsents, acceptConsents } from "../controllers/legal-consent.controller.js";

import { totpStatus, totpSetup, totpEnable, totpVerify, totpDisable, totpRegenerate } from "../controllers/totp.controller.js";

const router = Router();
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "AUTH_RATE_LIMITED", message: "Too many requests. Try again later." },
});

router.post("/register", authLimiter, accountAuthLimiter(8), register);
router.post("/login", authLimiter, accountAuthLimiter(12), login);
router.post("/verify-email", authLimiter, accountAuthLimiter(15), verifyEmail);
router.post("/resend-otp", authLimiter, accountAuthLimiter(5), resendOtp);
router.post("/forgot-password", authLimiter, accountAuthLimiter(5), forgotPassword);
router.post("/verify-reset-otp", authLimiter, accountAuthLimiter(15), verifyResetOtp);
router.post("/reset-password", authLimiter, accountAuthLimiter(12), resetPassword);
router.post("/change-password", requireAuth, authLimiter, changePassword);
const mfaLimiter = rateLimit({windowMs:15*60*1000,limit:40,standardHeaders:true,legacyHeaders:false,message:{success:false,code:"MFA_RATE_LIMITED",message:"Too many factor requests. Try again later."}});
const mfaAccountLimiter = rateLimit({windowMs:15*60*1000,limit:15,standardHeaders:true,legacyHeaders:false,keyGenerator:(_req,res)=>"mfa-user:"+String(res.locals.authUserId),message:{success:false,code:"MFA_RATE_LIMITED",message:"Too many factor requests. Try again later."}});
router.get("/2fa/status", requireAuth, totpStatus);
router.post("/2fa/setup", requireAuth, mfaLimiter, mfaAccountLimiter, totpSetup);
router.post("/2fa/enable", requireAuth, mfaLimiter, mfaAccountLimiter, totpEnable);
router.post("/2fa/verify", mfaLimiter, totpVerify);
router.post("/2fa/disable", requireAuth, mfaLimiter, mfaAccountLimiter, totpDisable);
router.post("/2fa/recovery-codes/regenerate", requireAuth, mfaLimiter, mfaAccountLimiter, totpRegenerate);
router.get("/me", requireAuth, me);
router.get("/consents", requireAuth, getConsents);
router.post("/consents", requireAuth, authLimiter, acceptConsents);
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { success: false, code: "AUTH_RATE_LIMITED", message: "Too many refresh requests. Try again later." },
});
router.post("/refresh", refreshLimiter, refreshSession);
router.post("/logout", requireAuth, logout);
router.post("/logout-all", requireAuth, logoutAll);
router.get("/sessions", requireAuth, readSessions);
router.delete("/sessions/:id", requireAuth, deleteSession);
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

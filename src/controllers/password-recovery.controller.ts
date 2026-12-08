import { lockDeviceSession, revokeDeviceBindings } from "../services/device-session.service.js";
import type { Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { writeLog } from "../utils/structured-logger.js";
import { createOtp, hashPassword, verifyPassword } from "../services/auth.service.js";
import { sendPasswordResetCode } from "../services/email.service.js";
import { createResetToken, recoveryDigest, recoveryMatches } from "../services/password-recovery.service.js";
import { parseChangePassword, parseForgotPassword, parseResetOtp, parseResetPassword } from "../validators/password-recovery.validators.js";

type User = RowDataPacket & { idPengguna: number; email: string; password: string; authVersion: number; emailVerifiedAt: Date | null };
type Challenge = RowDataPacket & { codeHash: string; attempts: number; otpValid: number; recent: number; tokenValid: number; resetTokenHash: string | null };
const userColumns = "idPengguna, email, password, authVersion, emailVerifiedAt";
const generic = { success: true, message: "If the account is eligible, a password reset code will be sent when allowed" };
const invalidCode = { success: false, code: "INVALID_RESET_OTP", message: "Invalid or expired password reset code" };
const invalidToken = { success: false, code: "INVALID_RESET_TOKEN", message: "Invalid or expired password reset token" };

// Serialize all password-recovery mutations by locking the parent user first.
async function transaction<T>(action: (db: PoolConnection) => Promise<T>): Promise<T> {
  const db = await pool.getConnection();
  try { await db.beginTransaction(); const result = await action(db); await db.commit(); return result; }
  catch (error) { await db.rollback(); throw error; }
  finally { db.release(); }
}
async function byEmail(db: PoolConnection, email: string): Promise<User | undefined> {
  const [rows] = await db.execute<User[]>(`SELECT ${userColumns} FROM Pengguna WHERE email = ? LIMIT 1 FOR UPDATE`, [email]);
  return rows[0];
}
async function challenge(db: PoolConnection, id: number): Promise<Challenge | undefined> {
  const [rows] = await db.execute<Challenge[]>(`SELECT codeHash, attempts, resetTokenHash,
    (expiresAt > UTC_TIMESTAMP(6)) AS otpValid,
    (createdAt > DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 60 SECOND)) AS recent,
    (resetTokenExpiresAt IS NOT NULL AND resetTokenExpiresAt > UTC_TIMESTAMP(6)) AS tokenValid
    FROM password_reset_challenges WHERE idPengguna = ? FOR UPDATE`, [id]);
  return rows[0];
}
async function replacePassword(db: PoolConnection, user: User, newPassword: string): Promise<void> {
  const hash = await hashPassword(newPassword);
  await db.execute("UPDATE Pengguna SET password = ?, authVersion = authVersion + 1, passwordChangedAt = UTC_TIMESTAMP(6) WHERE idPengguna = ?", [hash, user.idPengguna]);
  await db.execute("DELETE FROM password_reset_challenges WHERE idPengguna = ?", [user.idPengguna]);
  await db.execute("UPDATE auth_sessions SET revokedAt = UTC_TIMESTAMP(6) WHERE idPengguna = ? AND revokedAt IS NULL", [user.idPengguna]);
  await revokeDeviceBindings(db,user.idPengguna,null);
}

// Dependency injection is for isolated HTTP tests, not a public OTP bypass.
export function createPasswordRecoveryHandlers(sendCode: (email: string, code: string) => Promise<void> = sendPasswordResetCode) {
  async function forgotPassword(req: Request, res: Response): Promise<void> {
    const parsed = parseForgotPassword(req.body);
    if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
    const delivery = await transaction(async (db) => {
      const user = await byEmail(db, parsed.data.email);
      if (!user?.emailVerifiedAt) return null;
      const previous = await challenge(db, user.idPengguna);
      // Do not let an unauthenticated resend invalidate an already verified reset token.
      if (previous && (previous.recent === 1 || previous.tokenValid === 1)) return null;
      const code = createOtp();
      const digest = recoveryDigest("RESET_OTP", user.idPengguna, code);
      await db.execute(`INSERT INTO password_reset_challenges
        (idPengguna, codeHash, expiresAt, attempts, createdAt, resetTokenHash, resetTokenExpiresAt)
        VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 5 MINUTE), 0, UTC_TIMESTAMP(6), NULL, NULL)
        ON DUPLICATE KEY UPDATE codeHash = VALUES(codeHash), expiresAt = VALUES(expiresAt),
        attempts = 0, createdAt = VALUES(createdAt), resetTokenHash = NULL, resetTokenExpiresAt = NULL`, [user.idPengguna, digest]);
      return { email: user.email, code };
    });
    if (delivery) {
      // Generic response even on provider failure. Never expose OTP or recipient eligibility.
      // Resend remains subject to its configured sender restrictions.
      try { await sendCode(delivery.email, delivery.code); } catch { writeLog("error", "auth.recovery_email_failed", {}); }
    }
    res.json(generic);
  }
  async function verifyResetOtp(req: Request, res: Response): Promise<void> {
    const parsed = parseResetOtp(req.body);
    if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
    const result = await transaction(async (db) => {
      const user = await byEmail(db, parsed.data.email);
      if (!user?.emailVerifiedAt) return { status: 400 as const };
      const record = await challenge(db, user.idPengguna);
      if (!record || record.otpValid !== 1 || record.resetTokenHash !== null) return { status: 400 as const };
      if (record.attempts >= 5) return { status: 429 as const };
      if (!recoveryMatches("RESET_OTP", user.idPengguna, parsed.data.code, record.codeHash)) {
        await db.execute("UPDATE password_reset_challenges SET attempts = attempts + 1 WHERE idPengguna = ?", [user.idPengguna]);
        return { status: 400 as const };
      }
      const resetToken = createResetToken();
      await db.execute(`UPDATE password_reset_challenges SET resetTokenHash = ?,
        resetTokenExpiresAt = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 10 MINUTE), expiresAt = UTC_TIMESTAMP(6)
        WHERE idPengguna = ?`, [recoveryDigest("RESET_TOKEN", user.idPengguna, resetToken), user.idPengguna]);
      return { status: 200 as const, resetToken };
    });
    if (result.status === 429) { res.status(429).json({ success: false, code: "RESET_OTP_ATTEMPTS_EXCEEDED", message: "Too many attempts. Request a new code." }); return; }
    if (result.status !== 200) { res.status(400).json(invalidCode); return; }
    res.json({ success: true, data: { resetToken: result.resetToken, expiresIn: 600 } });
  }
  async function resetPassword(req: Request, res: Response): Promise<void> {
    const parsed = parseResetPassword(req.body);
    if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
    const result = await transaction(async (db) => {
      const user = await byEmail(db, parsed.data.email);
      if (!user?.emailVerifiedAt) return "invalid";
      const record = await challenge(db, user.idPengguna);
      if (!record || record.tokenValid !== 1 || !record.resetTokenHash || !recoveryMatches("RESET_TOKEN", user.idPengguna, parsed.data.resetToken, record.resetTokenHash)) return "invalid";
      if (await verifyPassword(parsed.data.newPassword, user.password)) return "same";
      await replacePassword(db, user, parsed.data.newPassword);
      return "ok";
    });
    if (result === "invalid") { res.status(400).json(invalidToken); return; }
    if (result === "same") { res.status(422).json({ success: false, message: "New password must differ from current password" }); return; }
    res.json({ success: true, message: "Password reset successful; please log in again" });
  }
  async function changePassword(req: Request, res: Response): Promise<void> {
    const parsed = parseChangePassword(req.body);
    if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
    const result = await transaction(async (db) => {
      const [rows] = await db.execute<User[]>(`SELECT ${userColumns} FROM Pengguna WHERE idPengguna = ? FOR UPDATE`, [res.locals.authUserId]);
      const user = rows[0];
      if (!user?.emailVerifiedAt || user.authVersion !== res.locals.authVersion || !(await verifyPassword(parsed.data.currentPassword, user.password))) return false;
      // Recheck session under the same parent lock before changing credentials.
      const sessionId = (res.locals.authSessionId ?? null) as string | null;
      if (sessionId && !await lockDeviceSession(db,{userId:user.idPengguna,authVersion:user.authVersion,sessionId})) return false;
      await replacePassword(db, user, parsed.data.newPassword);
      return true;
    });
    if (!result) { res.status(401).json({ success: false, code: "INVALID_CREDENTIALS", message: "Invalid credentials or session" }); return; }
    res.json({ success: true, message: "Password changed; please log in again" });
  }
  return { forgotPassword, verifyResetOtp, resetPassword, changePassword };
}
export const { forgotPassword, verifyResetOtp, resetPassword, changePassword } = createPasswordRecoveryHandlers();

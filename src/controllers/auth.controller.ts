import type { Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import { devOtpForEmail } from "../config/dev-otp.js";
import { readLegalConfig } from "../config/legal-consent.js";
import { parseConsent } from "../validators/legal-consent.validators.js";
import { recordLegalConsent } from "../services/legal-consent.service.js";
import {
  createOtp,
  hashPassword,
  otpDigest,
  otpMatches,
  verifyPassword,
} from "../services/auth.service.js";
import { sendVerificationCode } from "../services/email.service.js";
import { createSession } from "../services/session.service.js";
import { parseDeviceMetadata } from "../validators/session.validators.js";
import {
  parseEmailOnly,
  parseLogin,
  parseRegister,
  parseVerification,
} from "../validators/auth.validators.js";

type UserRow = RowDataPacket & {
  idPengguna: number;
  nama: string;
  email: string;
  password: string;
  emailVerifiedAt: Date | null;
  authVersion: number;
};

type OtpRow = RowDataPacket & {
  codeHash: string;
  attempts: number;
  isValid: number;
};

type ExistsRow = RowDataPacket & { existsRecently: number };

async function findUser(email: string): Promise<UserRow | null> {
  const [rows] = await pool.execute<UserRow[]>(
    "SELECT idPengguna, nama, email, password, emailVerifiedAt, authVersion FROM Pengguna WHERE email = ? LIMIT 1",
    [email],
  );
  return rows[0] ?? null;
}

// Lock the parent first, consistently with verification and password recovery.
// Commit before external delivery. Concurrent resends cannot replace a fresh code.
async function createAndEmailOtp(idPengguna: number, email: string): Promise<void> {
  const db = await pool.getConnection();
  let delivery: { code: string; send: boolean } | undefined;
  try {
    await db.beginTransaction();
    const [users] = await db.execute<UserRow[]>("SELECT idPengguna,email,emailVerifiedAt FROM Pengguna WHERE idPengguna=? FOR UPDATE", [idPengguna]);
    if (users[0] && users[0].email === email && !users[0].emailVerifiedAt) {
      const [recent] = await db.execute<ExistsRow[]>("SELECT 1 AS existsRecently FROM email_verification_codes WHERE idPengguna=? AND createdAt > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 60 SECOND) LIMIT 1 FOR UPDATE", [idPengguna]);
      if (!recent.length) {
        const staticCode = devOtpForEmail(email, process.env);
        const code = staticCode ?? createOtp();
        await db.execute(`INSERT INTO email_verification_codes
          (idPengguna,codeHash,expiresAt,attempts,createdAt)
          VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE),0,UTC_TIMESTAMP())
          ON DUPLICATE KEY UPDATE codeHash=VALUES(codeHash),expiresAt=VALUES(expiresAt),attempts=0,createdAt=UTC_TIMESTAMP()`, [idPengguna,otpDigest(idPengguna,code)]);
        delivery = {code,send:staticCode===undefined};
      }
    }
    await db.commit();
  } catch (error) { await db.rollback(); throw error; }
  finally { db.release(); }
  if (delivery?.send) await sendVerificationCode(email,delivery.code);
}

export async function register(req: Request, res: Response): Promise<void> {
  const parsed = parseRegister(req.body);
  if (!parsed.ok) {
    res.status(422).json({ success: false, message: parsed.message });
    return;
  }
  const config = readLegalConfig();
  const consent = parseConsent(req.body, config, true);
  if (!consent.ok) { res.status(consent.status).json({success:false,code:consent.code,message:consent.message}); return; }
  const { fullName, email, password } = parsed.data;
  if (await findUser(email)) {
    res.status(409).json({ success: false, message: "Email already registered" });
    return;
  }

  let idPengguna: number;
  try {
    const passwordHash = await hashPassword(password);
    const db = await pool.getConnection();
    try {
      await db.beginTransaction();
      const [result] = await db.execute<ResultSetHeader>(
        `INSERT INTO Pengguna (nama, email, password, tanggalDaftar)
         VALUES (?, ?, ?, CURRENT_DATE())`, [fullName, email, passwordHash]);
      idPengguna = result.insertId;
      if (consent.data && config.mode !== "disabled") await recordLegalConsent(db,idPengguna,config);
      await db.commit();
    } catch (error) { await db.rollback(); throw error; }
    finally { db.release(); }
  } catch (error: unknown) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      res.status(409).json({ success: false, message: "Email already registered" });
      return;
    }
    throw error;
  }

  try {
    await createAndEmailOtp(idPengguna, email);
  } catch {
    // Account remains unverified; client can use /resend-otp later.
    res
      .status(503)
      .json({
        success: false,
        message: "Account created, but verification email was not sent. Retry verification later.",
      });
    return;
  }
  res
    .status(201)
    .json({ success: true, message: "Registration successful; verify your email with the OTP" });
}

export async function login(req: Request, res: Response): Promise<void> {
  const parsed = parseLogin(req.body);
  if (!parsed.ok) {
    res.status(422).json({ success: false, message: parsed.message });
    return;
  }
  const metadata = parseDeviceMetadata(req.body);
  if (!metadata.ok) { res.status(422).json({ success: false, message: metadata.message }); return; }
  const user = await findUser(parsed.data.email);
  const passwordValid = await verifyPassword(parsed.data.password, user?.password ?? ("scrypt$" + "0".repeat(32) + "$" + "0".repeat(128)));
  if (!user || !passwordValid) {
    res.status(401).json({ success: false, code: "INVALID_CREDENTIALS", message: "Invalid email or password" });
    return;
  }
  if (!user.emailVerifiedAt) {
    res
      .status(403)
      .json({ success: false, message: "Email not verified", code: "EMAIL_NOT_VERIFIED" });
    return;
  }
  const result = await createSession(user.idPengguna, user.authVersion, metadata.data);
  if (result.kind !== "ok") {
    if (result.kind === "limit") { res.status(409).json({ success: false, code: "SESSION_LIMIT", message: "Active session limit reached; revoke another session" }); return; }
    res.status(401).json({ success: false, code: "INVALID_CREDENTIALS", message: "Invalid email or password" }); return;
  }
  res.json({
    success: true,
    data: { ...result.data, user: { id: user.idPengguna, name: user.nama, email: user.email } },
  });
}

export async function resendOtp(req: Request, res: Response): Promise<void> {
  const parsed = parseEmailOnly(req.body);
  if (!parsed.ok) {
    res.status(422).json({ success: false, message: parsed.message });
    return;
  }
  const user = await findUser(parsed.data.email);
  const generic = {
    success: true,
    message: "If this email needs verification, a code will be sent when allowed",
  };
  if (!user || user.emailVerifiedAt) {
    res.json(generic);
    return;
  }
  try {
    await createAndEmailOtp(user.idPengguna, user.email);
  } catch {
    // Generic response avoids disclosing registration status.
  }
  res.json(generic);
}

export async function verifyEmail(req: Request, res: Response): Promise<void> {
  const parsed = parseVerification(req.body);
  if (!parsed.ok) {
    res.status(422).json({ success: false, message: parsed.message });
    return;
  }
  const user = await findUser(parsed.data.email);
  if (!user) {
    res.status(400).json({ success: false, code: "INVALID_VERIFICATION_OTP", message: "Invalid or expired verification code" });
    return;
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [locked] = await connection.execute<UserRow[]>("SELECT idPengguna,emailVerifiedAt FROM Pengguna WHERE idPengguna=? FOR UPDATE", [user.idPengguna]);
    if (!locked[0]) {
      await connection.rollback();
      res.status(400).json({success:false,code:"INVALID_VERIFICATION_OTP",message:"Invalid or expired verification code"}); return;
    }
    if (locked[0].emailVerifiedAt) {
      await connection.commit();
      res.json({success:true,message:"Email already verified"}); return;
    }
    const [rows] = await connection.execute<OtpRow[]>(
      `SELECT codeHash, attempts, (expiresAt > UTC_TIMESTAMP()) AS isValid
       FROM email_verification_codes WHERE idPengguna = ? FOR UPDATE`,
      [user.idPengguna],
    );
    const record = rows[0];
    if (!record || record.isValid !== 1) {
      await connection.rollback();
      res.status(400).json({ success: false, code: "INVALID_VERIFICATION_OTP", message: "Invalid or expired verification code" });
      return;
    }
    if (record.attempts >= 5) {
      await connection.rollback();
      res.status(429).json({ success: false, code: "VERIFICATION_OTP_ATTEMPTS_EXCEEDED", message: "Too many attempts. Request a new code." });
      return;
    }
    if (!otpMatches(user.idPengguna, parsed.data.code, record.codeHash)) {
      await connection.execute(
        "UPDATE email_verification_codes SET attempts = attempts + 1 WHERE idPengguna = ?",
        [user.idPengguna],
      );
      await connection.commit();
      res.status(400).json({ success: false, code: "INVALID_VERIFICATION_OTP", message: "Invalid or expired verification code" });
      return;
    }
    await connection.execute(
      "UPDATE Pengguna SET emailVerifiedAt = UTC_TIMESTAMP() WHERE idPengguna = ?",
      [user.idPengguna],
    );
    await connection.execute("DELETE FROM email_verification_codes WHERE idPengguna = ?", [
      user.idPengguna,
    ]);
    await connection.commit();
    res.json({ success: true, message: "Email verified; you can now log in" });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export { readProfile as me } from "./profile.controller.js";

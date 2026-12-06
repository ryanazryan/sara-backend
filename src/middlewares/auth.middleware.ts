import type { RequestHandler } from "express";
import { verifyAccessClaims } from "../services/auth.service.js";
import pool from "../config/database.js";
import type { RowDataPacket } from "mysql2";

export const requireAuth: RequestHandler = async (req, res, next) => {
  const header = req.header("authorization") ?? "";
  const match = /^Bearer (\S+)$/i.exec(header);
  const claims = match ? await verifyAccessClaims(match[1]) : null;
  if (!claims) {
    res.status(401).json({ success: false, message: "Missing or invalid access token" });
    return;
  }
  const [rows] = await pool.execute<(RowDataPacket & { authVersion: number; sessionValid: number })[]>(
    `SELECT u.authVersion, EXISTS(SELECT 1 FROM auth_sessions s
       WHERE s.idSession = ? AND s.idPengguna = u.idPengguna AND s.authVersion = u.authVersion
         AND s.revokedAt IS NULL AND s.expiresAt > UTC_TIMESTAMP(6)) AS sessionValid
     FROM Pengguna u WHERE u.idPengguna = ? LIMIT 1`, [claims.sessionId, claims.userId],
  );
  if (!rows[0] || rows[0].authVersion !== claims.authVersion || (claims.sessionId !== null && rows[0].sessionValid !== 1)) {
    res.status(401).json({ success: false, code: "SESSION_REVOKED", message: "Missing or invalid access token" });
    return;
  }
  res.locals.authUserId = claims.userId;
  res.locals.authVersion = claims.authVersion;
  res.locals.authSessionId = claims.sessionId;
  next();
};

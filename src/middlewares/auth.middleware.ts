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
  const [rows] = await pool.execute<(RowDataPacket & { authVersion: number })[]>(
    "SELECT authVersion FROM Pengguna WHERE idPengguna = ? LIMIT 1", [claims.userId],
  );
  if (!rows[0] || rows[0].authVersion !== claims.authVersion) {
    res.status(401).json({ success: false, code: "SESSION_REVOKED", message: "Missing or invalid access token" });
    return;
  }
  res.locals.authUserId = claims.userId;
  res.locals.authVersion = claims.authVersion;
  next();
};

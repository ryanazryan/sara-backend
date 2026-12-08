import { revokeDeviceBindings } from "./device-session.service.js";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { issueAccessToken } from "./auth.service.js";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_SESSION_TTL_DAYS, MAX_ACTIVE_SESSIONS, createRefreshToken, refreshTokenDigest } from "./session-token.service.js";
import type { DeviceMetadata } from "../validators/session.validators.js";

type User = RowDataPacket & { authVersion: number; emailVerified: number };
type Session = RowDataPacket & { idSession: string; authVersion: number; active: number; expiresAt: string };
type SessionOwner = RowDataPacket & { idSession: string; idPengguna: number };
type RefreshRow = RowDataPacket & { consumed: number };
type SessionListRow = RowDataPacket & { idSession: string; deviceName: string | null; platform: string | null; createdAt: string; lastRefreshedAt: string; expiresAt: string };
export type SessionClaims = { userId: number; authVersion: number; sessionId: string | null };
export type SessionTokens = { token: string; refreshToken: string; expiresIn: number; refreshExpiresAt: string; sessionId: string };

async function transaction<T>(fn: (db: PoolConnection) => Promise<T>): Promise<T> {
  const db = await pool.getConnection();
  try { await db.beginTransaction(); const result = await fn(db); await db.commit(); return result; }
  catch (error) { await db.rollback(); throw error; }
  finally { db.release(); }
}
// Lock order is always user -> session -> refresh token, including password changes.
async function lockUser(db: PoolConnection, userId: number): Promise<User | undefined> {
  const [rows] = await db.execute<User[]>("SELECT authVersion, (emailVerifiedAt IS NOT NULL) AS emailVerified FROM Pengguna WHERE idPengguna = ? FOR UPDATE", [userId]);
  return rows[0];
}
async function lockSession(db: PoolConnection, userId: number, sessionId: string): Promise<Session | undefined> {
  const [rows] = await db.execute<Session[]>(`SELECT idSession, authVersion,
    (revokedAt IS NULL AND expiresAt > UTC_TIMESTAMP(6)) AS active,
    DATE_FORMAT(expiresAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
    FROM auth_sessions WHERE idSession = ? AND idPengguna = ? FOR UPDATE`, [sessionId, userId]);
  return rows[0];
}
async function tokens(db: PoolConnection, userId: number, version: number, session: Session): Promise<SessionTokens> {
  const refreshToken = createRefreshToken();
  await db.execute("INSERT INTO auth_refresh_tokens (tokenHash, idSession, createdAt) VALUES (?, ?, UTC_TIMESTAMP(6))", [refreshTokenDigest(refreshToken), session.idSession]);
  const token = await issueAccessToken(userId, version, session.idSession);
  return { token, refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS, refreshExpiresAt: session.expiresAt, sessionId: session.idSession };
}
export async function createSession(userId: number, expectedVersion: number, device: DeviceMetadata): Promise<{ kind: "ok"; data: SessionTokens } | { kind: "invalid" | "limit" }> {
  return transaction(async (db) => {
    const user = await lockUser(db,userId);
    if (!user?.emailVerified || user.authVersion !== expectedVersion) return {kind:"invalid"};
    const [f] = await db.execute<RowDataPacket[]>("SELECT 1 FROM user_totp WHERE idPengguna=? AND enabledAt IS NOT NULL FOR UPDATE",[userId]);
    if(f.length) return {kind:"invalid"}; // Password-only helper may never bypass MFA.
    return createSessionLocked(db,userId,expectedVersion,device);
  });
}
// Internal helper: caller must hold user lock and authorize password-only or MFA path.
export async function createSessionLocked(db: PoolConnection, userId: number, expectedVersion: number, device: DeviceMetadata): Promise<{ kind: "ok"; data: SessionTokens } | { kind: "invalid" | "limit" }> {
    const user = await lockUser(db, userId);
    // The password was checked before taking this lock. A password change increments authVersion.
    if (!user?.emailVerified || user.authVersion !== expectedVersion) return { kind: "invalid" };
    // Delete expired sessions and their token histories for this user; never delete a live session's spent tokens.
    await db.execute("DELETE FROM auth_sessions WHERE idPengguna = ? AND expiresAt <= UTC_TIMESTAMP(6)", [userId]);
    const [active] = await db.execute<RowDataPacket[]>("SELECT idSession FROM auth_sessions WHERE idPengguna = ? AND authVersion = ? AND revokedAt IS NULL AND expiresAt > UTC_TIMESTAMP(6) FOR UPDATE", [userId, expectedVersion]);
    if (active.length >= MAX_ACTIVE_SESSIONS) return { kind: "limit" };
    const idSession = randomUUID();
    await db.execute(`INSERT INTO auth_sessions (idSession, idPengguna, authVersion, deviceName, platform, createdAt, lastRefreshedAt, expiresAt)
      VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), DATE_ADD(UTC_TIMESTAMP(6), INTERVAL ${REFRESH_SESSION_TTL_DAYS} DAY))`,
      [idSession, userId, expectedVersion, device.deviceName, device.platform]);
    const session = await lockSession(db, userId, idSession);
    if (!session) throw new Error("Session insert not visible");
    return { kind: "ok", data: await tokens(db, userId, expectedVersion, session) };
}
export async function rotateRefreshToken(rawToken: string): Promise<{ kind: "ok"; data: SessionTokens } | { kind: "invalid" | "reused" }> {
  const hash = refreshTokenDigest(rawToken);
  // Non-locking lookup outside transaction discovers owner only; all authoritative checks are below.
  const [matches] = await pool.execute<SessionOwner[]>(`SELECT t.idSession, s.idPengguna FROM auth_refresh_tokens t JOIN auth_sessions s ON s.idSession = t.idSession WHERE t.tokenHash = ? LIMIT 1`, [hash]);
  const match = matches[0];
  if (!match) return { kind: "invalid" };
  return transaction(async (db) => {
    const user = await lockUser(db, match.idPengguna);
    if (!user?.emailVerified) return { kind: "invalid" };
    const session = await lockSession(db, match.idPengguna, match.idSession);
    if (!session?.active || session.authVersion !== user.authVersion) return { kind: "invalid" };
    const [rows] = await db.execute<RefreshRow[]>("SELECT (consumedAt IS NOT NULL) AS consumed FROM auth_refresh_tokens WHERE tokenHash = ? AND idSession = ? FOR UPDATE", [hash, match.idSession]);
    if (!rows[0]) return { kind: "invalid" };
    if (rows[0].consumed) {
      // COMMIT revocation even though the response is 401. All descendants and access tokens become invalid.
      await db.execute("UPDATE auth_sessions SET revokedAt = UTC_TIMESTAMP(6) WHERE idSession = ? AND idPengguna = ? AND revokedAt IS NULL", [match.idSession, match.idPengguna]);
      await revokeDeviceBindings(db,match.idPengguna,match.idSession);
      return { kind: "reused" };
    }
    await db.execute("UPDATE auth_refresh_tokens SET consumedAt = UTC_TIMESTAMP(6) WHERE tokenHash = ? AND idSession = ?", [hash, match.idSession]);
    await db.execute("UPDATE auth_sessions SET lastRefreshedAt = UTC_TIMESTAMP(6) WHERE idSession = ? AND idPengguna = ?", [match.idSession, match.idPengguna]);
    return { kind: "ok", data: await tokens(db, match.idPengguna, user.authVersion, session) };
  });
}
async function authorizeMutation(db: PoolConnection, claims: SessionClaims): Promise<boolean> {
  const user = await lockUser(db, claims.userId);
  if (!user?.emailVerified || user.authVersion !== claims.authVersion) return false;
  if (claims.sessionId === null) return true; // Legacy token; no individual session exists.
  const session = await lockSession(db, claims.userId, claims.sessionId);
  return Boolean(session?.active && session.authVersion === claims.authVersion);
}
export async function revokeSession(claims: SessionClaims, target: string): Promise<"ok" | "invalid" | "missing"> {
  return transaction(async (db) => {
    if (!(await authorizeMutation(db, claims))) return "invalid";
    const session = await lockSession(db, claims.userId, target);
    if (!session) return "missing";
    await db.execute("UPDATE auth_sessions SET revokedAt = COALESCE(revokedAt, UTC_TIMESTAMP(6)) WHERE idSession = ? AND idPengguna = ?", [target, claims.userId]);
    await revokeDeviceBindings(db,claims.userId,target);
    return "ok";
  });
}
export async function revokeAllSessions(claims: SessionClaims): Promise<boolean> {
  return transaction(async (db) => {
    if (!(await authorizeMutation(db, claims))) return false;
    await db.execute("UPDATE Pengguna SET authVersion = authVersion + 1 WHERE idPengguna = ?", [claims.userId]);
    await db.execute("UPDATE auth_sessions SET revokedAt = UTC_TIMESTAMP(6) WHERE idPengguna = ? AND revokedAt IS NULL", [claims.userId]);
    await revokeDeviceBindings(db,claims.userId,null);
    return true;
  });
}
export async function listSessions(claims: SessionClaims) {
  const [rows] = await pool.execute<SessionListRow[]>(`SELECT s.idSession, s.deviceName, s.platform,
    DATE_FORMAT(s.createdAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,
    DATE_FORMAT(s.lastRefreshedAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS lastRefreshedAt,
    DATE_FORMAT(s.expiresAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
    FROM auth_sessions s JOIN Pengguna u ON u.idPengguna = s.idPengguna AND u.authVersion = s.authVersion
    WHERE s.idPengguna = ? AND s.authVersion = ? AND s.revokedAt IS NULL AND s.expiresAt > UTC_TIMESTAMP(6)
    ORDER BY s.createdAt DESC, s.idSession DESC LIMIT ${MAX_ACTIVE_SESSIONS}`, [claims.userId, claims.authVersion]);
  return rows.map(row => ({ sessionId: row.idSession, deviceName: row.deviceName, platform: row.platform,
    createdAt: row.createdAt, lastRefreshedAt: row.lastRefreshedAt, expiresAt: row.expiresAt, current: row.idSession === claims.sessionId }));
}

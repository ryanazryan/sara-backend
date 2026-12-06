import { createHash, randomBytes } from "node:crypto";
export const ACCESS_TOKEN_TTL_SECONDS = 900;
export const REFRESH_SESSION_TTL_DAYS = 30;
export const MAX_ACTIVE_SESSIONS = 20;
export function createRefreshToken(): string { return randomBytes(32).toString("hex"); }
// 256-bit uniformly random secret: a one-way digest is sufficient; no raw refresh token is stored.
export function refreshTokenDigest(token: string): string {
  return createHash("sha256").update("SARA_REFRESH_V1:").update(token).digest("hex");
}

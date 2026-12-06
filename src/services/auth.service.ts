import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { SignJWT, jwtVerify } from "jose";
import { ACCESS_TOKEN_TTL_SECONDS } from "./session-token.service.js";
import { validSessionId } from "../validators/session.validators.js";

const scryptAsync = promisify(scrypt);
const HASH_SCHEME = "scrypt";
const MAX_USER_ID = 4_294_967_295; // MySQL INT UNSIGNED
const MAX_JWT_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

function secretBytes(name: "JWT_SECRET" | "OTP_PEPPER"): Uint8Array {
  const secret = process.env[name];
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error(`${name} must be set to at least 32 bytes`);
  }
  return new TextEncoder().encode(secret);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${HASH_SCHEME}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, keyHex] = stored.split("$");
  if (
    scheme !== HASH_SCHEME ||
    !saltHex ||
    !keyHex ||
    saltHex.length !== 32 ||
    keyHex.length !== 128
  ) {
    return false;
  }
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(keyHex)) return false;
  const actual = (await scryptAsync(password, Buffer.from(saltHex, "hex"), 64)) as Buffer;
  const expected = Buffer.from(keyHex, "hex");
  return timingSafeEqual(actual, expected);
}

export function createOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function otpDigest(idPengguna: number, code: string): string {
  return createHmac("sha256", secretBytes("OTP_PEPPER"))
    .update(`${idPengguna}:${code}`)
    .digest("hex");
}

export function otpMatches(idPengguna: number, code: string, stored: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(stored)) return false;
  return timingSafeEqual(
    Buffer.from(otpDigest(idPengguna, code), "hex"),
    Buffer.from(stored, "hex"),
  );
}

export async function issueAccessToken(idPengguna: number, authVersion = 0, sessionId?: string): Promise<string> {
  if (!Number.isSafeInteger(idPengguna) || idPengguna < 1 || idPengguna > MAX_USER_ID) {
    throw new Error("Invalid user ID for access token");
  }
  if (!Number.isSafeInteger(authVersion) || authVersion < 0 || authVersion > MAX_USER_ID) throw new Error("Invalid auth version");
  if (sessionId !== undefined && !validSessionId(sessionId)) throw new Error("Invalid session ID for access token");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ authVersion, ...(sessionId === undefined ? {} : { sid: sessionId }) })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(String(idPengguna))
    .setIssuedAt(now)
    .setExpirationTime(now + (sessionId === undefined ? MAX_JWT_LIFETIME_SECONDS : ACCESS_TOKEN_TTL_SECONDS))
    .sign(secretBytes("JWT_SECRET"));
}

export async function verifyAccessClaims(token: string): Promise<{ userId: number; authVersion: number; sessionId: string | null } | null> {
  try {
    const { payload, protectedHeader } = await jwtVerify(token, secretBytes("JWT_SECRET"), {
      algorithms: ["HS256"],
      requiredClaims: ["sub", "iat", "exp"],
    });
    if (protectedHeader.typ !== "JWT" || typeof payload.sub !== "string" ||
        !/^[1-9]\d*$/.test(payload.sub) || typeof payload.iat !== "number" ||
        typeof payload.exp !== "number") return null;
    const now = Math.floor(Date.now() / 1000);
    if (payload.iat > now + 60 || payload.exp <= payload.iat ||
        payload.exp - payload.iat > MAX_JWT_LIFETIME_SECONDS + 60) return null;
    const id = Number(payload.sub);
    const version = payload.authVersion === undefined ? 0 : payload.authVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || version > MAX_USER_ID) return null;
    const sid = payload.sid;
    if (sid !== undefined && (!validSessionId(sid) || payload.authVersion === undefined || payload.exp - payload.iat > ACCESS_TOKEN_TTL_SECONDS)) return null;
    return Number.isSafeInteger(id) && id >= 1 && id <= MAX_USER_ID ? { userId: id, authVersion: version, sessionId: sid === undefined ? null : sid as string } : null;
  } catch {
    return null;
  }
}

// Preserve the existing helper contract for callers that only inspect signed claims.
export async function verifyAccessToken(token: string): Promise<number | null> {
  return (await verifyAccessClaims(token))?.userId ?? null;
}

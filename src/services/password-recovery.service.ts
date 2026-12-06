import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Domain separation prevents verification OTPs from being accepted as reset OTPs.
export function recoveryDigest(purpose: "RESET_OTP" | "RESET_TOKEN", userId: number, value: string): string {
  const pepper = process.env.OTP_PEPPER;
  if (!pepper || Buffer.byteLength(pepper) < 32) throw new Error("OTP_PEPPER must be at least 32 bytes");
  return createHmac("sha256", pepper).update(`${purpose}:${userId}:${value}`).digest("hex");
}

export function recoveryMatches(purpose: "RESET_OTP" | "RESET_TOKEN", userId: number, value: string, stored: string): boolean {
  return /^[0-9a-f]{64}$/i.test(stored) && timingSafeEqual(
    Buffer.from(recoveryDigest(purpose, userId, value), "hex"), Buffer.from(stored, "hex"),
  );
}

export function createResetToken(): string {
  return randomBytes(32).toString("hex");
}

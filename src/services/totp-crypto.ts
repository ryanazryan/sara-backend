import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(secret: Buffer): string {
  let acc = 0, bits = 0, out = "";
  for (const byte of secret) {
    acc = (acc << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; out += alphabet[(acc >>> bits) & 31]; }
  }
  if (bits) out += alphabet[(acc << (5 - bits)) & 31];
  return out;
}
export function totpAt(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", secret).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
export function matchStep(secret: Buffer, code: string, nowMs: number, last: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(nowMs / 30_000);
  // Prefer newest matching step; never accept a step already consumed.
  for (const candidate of [step + 1, step, step - 1]) {
    if (candidate >= 0 && candidate > last && timingSafeEqual(Buffer.from(totpAt(secret, candidate)), Buffer.from(code))) return candidate;
  }
  return null;
}
export function encryptionKey(): Buffer | null {
  const raw = process.env.TOTP_ENCRYPTION_KEY;
  if (!raw) return null;
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) throw Error("TOTP_ENCRYPTION_KEY must be canonical base64 of 32 random bytes");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64") !== raw) throw Error("Invalid TOTP_ENCRYPTION_KEY");
  return key;
}
function aad(user: number) { return Buffer.from(`sara:totp:v1:${user}`); }
export function seal(secret: Buffer, key: Buffer, user: number): string {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(user));
  return Buffer.concat([iv, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString("base64");
}
export function unseal(value: string, key: Buffer, user: number): Buffer {
  const packed = Buffer.from(value, "base64");
  if (packed.length !== 48) throw Error("Invalid encrypted TOTP secret");
  const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
  decipher.setAAD(aad(user)); decipher.setAuthTag(packed.subarray(32));
  return Buffer.concat([decipher.update(packed.subarray(12, 32)), decipher.final()]);
}
export function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }
export function recoverySet() {
  const codes = Array.from({length: 10}, () => randomBytes(16).toString("hex").toUpperCase().match(/.{4}/g)!.join("-"));
  return { codes, hashes: codes.map(code => digest(code.replace(/-/g, ""))) };
}
export function recoveryHash(code: string): string | null {
  const normalized = code.trim().toUpperCase().replace(/-/g, "");
  return /^[A-F0-9]{32}$/.test(normalized) ? digest(normalized) : null;
}
export function provisioningUri(email: string, secret: Buffer): string {
  return `otpauth://totp/${encodeURIComponent("SARA:" + email)}?secret=${base32(secret)}&issuer=SARA&algorithm=SHA1&digits=6&period=30`;
}

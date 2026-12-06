import { NAME_REGEX } from "./auth.validators.js";

export type ProfileFields = { name?: string; phoneNumber?: string | null };
type Validation<T> = { ok: true; data: T } | { ok: false; message: string };
export const MAX_PROFILE_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_PROFILE_PHOTO_DIMENSION = 4096;
export type PhotoMime = "image/png" | "image/jpeg";

export function parseProfilePatch(input: unknown): Validation<ProfileFields> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, message: "Invalid profile body" };
  }
  const body = input as Record<string, unknown>;
  if (!Object.keys(body).length || Object.keys(body).some(key => key !== "name" && key !== "phoneNumber")) {
    return { ok: false, message: "Profile accepts only name and phoneNumber" };
  }
  const data: ProfileFields = {};
  if (Object.hasOwn(body, "name")) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 2 || name.length > 100 || !NAME_REGEX.test(name) || /[\x00-\x1f\x7f]/.test(name)) {
      return { ok: false, message: "Name must contain 2-100 characters and a letter" };
    }
    data.name = name;
  }
  if (Object.hasOwn(body, "phoneNumber")) {
    const phone = body.phoneNumber;
    if (phone !== null && (typeof phone !== "string" || !/^\+[1-9]\d{6,14}$/.test(phone))) {
      return { ok: false, message: "phoneNumber must be an international number (e.g. +6281234567890) or null" };
    }
    data.phoneNumber = phone as string | null;
  }
  return { ok: true, data };
}

export function profilePhotoMime(value: string | undefined): PhotoMime | null {
  const mime = value?.split(";")[0].trim().toLowerCase();
  return mime === "image/png" || mime === "image/jpeg" ? mime : null;
}

function validDimensions(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= MAX_PROFILE_PHOTO_DIMENSION && height <= MAX_PROFILE_PHOTO_DIMENSION;
}

// Bounded structural checks, not a complete image decoder or metadata sanitizer.
function validPng(bytes: Buffer): boolean {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return false;
  let offset = 8;
  let hasData = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > bytes.length) return false;
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13 || !validDimensions(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12))) return false;
    } else if (type === "IHDR") return false;
    if (type === "IDAT" && length > 0) hasData = true;
    if (type === "IEND") return length === 0 && hasData && end === bytes.length;
    offset = end;
  }
  return false;
}

function validJpeg(bytes: Buffer): boolean {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;
  let offset = 2;
  let hasFrame = false;
  while (offset + 4 <= bytes.length - 2) {
    if (bytes[offset++] !== 0xff) return false;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xd8 || marker === 0x00 || offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length - 2) return false;
    // Baseline, extended sequential, or progressive JPEG.
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8 || !validDimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3))) return false;
      hasFrame = true;
    }
    if (marker === 0xda) return hasFrame && length >= 6 && offset + length < bytes.length - 2;
    offset += length;
  }
  return false;
}

export function validProfilePhoto(mime: PhotoMime, bytes: unknown): bytes is Buffer {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_PROFILE_PHOTO_BYTES) return false;
  return mime === "image/png" ? validPng(bytes) : mime === "image/jpeg" && validJpeg(bytes);
}

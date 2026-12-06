import express, { type Request, type Response, type RequestHandler } from "express";
import type { RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import { MAX_PROFILE_PHOTO_BYTES, parseProfilePatch, profilePhotoMime, validProfilePhoto } from "../validators/profile.validators.js";

type ProfileRow = RowDataPacket & {
  id: number;
  name: string;
  email: string;
  emailVerified: number;
  phoneNumber: string | null;
  photoUpdatedAt: string | null;
};
type PhotoRow = RowDataPacket & { mimeType: string; imageData: Buffer };
const owner = (res: Response): number => res.locals.authUserId as number;

async function profile(id: number) {
  const [rows] = await pool.execute<ProfileRow[]>(
    `SELECT u.idPengguna AS id, u.nama AS name, u.email,
      (u.emailVerifiedAt IS NOT NULL) AS emailVerified, u.phoneNumber,
      DATE_FORMAT(p.updatedAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS photoUpdatedAt
     FROM Pengguna u LEFT JOIN user_profile_photos p ON p.idPengguna = u.idPengguna
     WHERE u.idPengguna = ? LIMIT 1`, [id],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email, emailVerified: Boolean(row.emailVerified),
    phoneNumber: row.phoneNumber, photoPath: row.photoUpdatedAt === null ? null : "/api/auth/me/photo",
    photoUpdatedAt: row.photoUpdatedAt };
}

export async function readProfile(_req: Request, res: Response): Promise<void> {
  const data = await profile(owner(res));
  if (!data) { res.status(404).json({ success: false, message: "User not found" }); return; }
  res.json({ success: true, data });
}

export async function updateProfile(req: Request, res: Response): Promise<void> {
  const parsed = parseProfilePatch(req.body);
  if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
  const clauses: string[] = [];
  const values: Array<string | number | null> = [];
  if (parsed.data.name !== undefined) { clauses.push("nama = ?"); values.push(parsed.data.name); }
  if (parsed.data.phoneNumber !== undefined) { clauses.push("phoneNumber = ?"); values.push(parsed.data.phoneNumber); }
  await pool.execute(`UPDATE Pengguna SET ${clauses.join(", ")} WHERE idPengguna = ?`, [...values, owner(res)]);
  await readProfile(req, res);
}

// Called AFTER requireAuth and rate limiter. JSON parser remains capped at 64 KiB.
const parsePhotoBytes = express.raw({ type: () => true, limit: MAX_PROFILE_PHOTO_BYTES, inflate: false });
export const readPhotoBody: RequestHandler = (req, res, next) => {
  if (!profilePhotoMime(req.header("content-type"))) {
    res.status(415).json({ success: false, message: "Use raw image/jpeg or image/png body" }); return;
  }
  parsePhotoBytes(req, res, (error?: unknown) => {
    if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
      res.status(413).json({ success: false, message: "Profile photo exceeds 2 MiB limit" }); return;
    }
    if (error) { next(error); return; }
    next();
  });
};

export async function uploadProfilePhoto(req: Request, res: Response): Promise<void> {
  const mime = profilePhotoMime(req.header("content-type"));
  if (!mime || !validProfilePhoto(mime, req.body)) {
    res.status(422).json({ success: false, message: "Invalid image or dimensions; use JPEG/PNG up to 4096 x 4096" }); return;
  }
  await pool.execute(
    `INSERT INTO user_profile_photos (idPengguna, mimeType, imageData, updatedAt)
     VALUES (?, ?, ?, UTC_TIMESTAMP(6))
     ON DUPLICATE KEY UPDATE mimeType = VALUES(mimeType), imageData = VALUES(imageData), updatedAt = UTC_TIMESTAMP(6)`,
    [owner(res), mime, req.body],
  );
  await readProfile(req, res);
}

export async function readProfilePhoto(_req: Request, res: Response): Promise<void> {
  const [rows] = await pool.execute<PhotoRow[]>(
    "SELECT mimeType, imageData FROM user_profile_photos WHERE idPengguna = ? LIMIT 1", [owner(res)],
  );
  const photo = rows[0];
  if (!photo) { res.status(404).json({ success: false, message: "Profile photo not found" }); return; }
  const mime = profilePhotoMime(photo.mimeType);
  if (!mime) throw new Error("Invalid stored photo type");
  res.set("Content-Type", mime);
  res.set("Content-Disposition", "inline");
  res.set("Cache-Control", "private, no-store");
  res.set("Content-Security-Policy", "default-src 'none'; sandbox");
  res.send(photo.imageData);
}

export async function deleteProfilePhoto(_req: Request, res: Response): Promise<void> {
  await pool.execute("DELETE FROM user_profile_photos WHERE idPengguna = ?", [owner(res)]);
  res.status(204).end();
}

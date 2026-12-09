import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { lockScheduleOwner } from "./schedule-consistency.service.js";
import { mergePreferences, type NotificationPreferences, type PreferencesPatch } from "../validators/notification-preferences.validators.js";
import { decodePreferences, preferenceColumns, type PreferenceColumns } from "./notification-preferences.policy.js";

export class PreferencesError extends Error {
  constructor(public readonly status: number, message: string) { super(message); this.name = "PreferencesError"; }
}
export async function readPreferences(owner: number, db?: PoolConnection): Promise<NotificationPreferences> {
  const [rows] = await (db ?? pool).execute<(RowDataPacket & PreferenceColumns)[]>(
    `SELECT ${preferenceColumns} FROM Pengguna u LEFT JOIN user_notification_preferences p ON p.idPengguna=u.idPengguna WHERE u.idPengguna=?${db ? " FOR UPDATE" : ""}`, [owner]);
  if (!rows[0]) throw new PreferencesError(401, "Invalid account");
  const p = decodePreferences(rows[0]);
  if (!p) throw Error("Invalid stored notification preferences");
  return p;
}
/** Serialize partial updates per account; validate the combined state under lock. */
export async function updatePreferences(owner: number, patch: PreferencesPatch): Promise<NotificationPreferences> {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    if (!await lockScheduleOwner(db, owner)) throw new PreferencesError(401, "Invalid account");
    const next = mergePreferences(await readPreferences(owner, db), patch);
    if (!next.ok) throw new PreferencesError(422, next.message);
    const p = next.data;
    const values = [Number(p.pushEnabled), Number(p.activityRemindersEnabled), Number(p.quietHoursEnabled), p.quietHoursStart + ":00", p.quietHoursEnd + ":00", p.timeZone];
    await db.execute(`INSERT INTO user_notification_preferences(idPengguna,pushEnabled,activityRemindersEnabled,quietHoursEnabled,quietHoursStart,quietHoursEnd,timeZone,createdAt,updatedAt)
      VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))
      ON DUPLICATE KEY UPDATE pushEnabled=?,activityRemindersEnabled=?,quietHoursEnabled=?,quietHoursStart=?,quietHoursEnd=?,timeZone=?,updatedAt=UTC_TIMESTAMP(6)`, [owner, ...values, ...values]);
    await db.commit(); return p;
  } catch (error) { await db.rollback(); throw error; }
  finally { db.release(); }
}

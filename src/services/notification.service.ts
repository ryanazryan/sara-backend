import { liveDeviceSession } from "./device-session.service.js";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import { type NotificationSender, NotificationSendError, notificationSenderFromEnv } from "./notification-provider.service.js";
import { processDueReminders } from "./reminder.service.js";
import { decodePreferences, evaluateNotificationPreferences, preferenceColumns, type PreferenceColumns } from "./notification-preferences.policy.js";

const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 90;
const QUIET_RECHECK_SECONDS = 60;
type IdRow = RowDataPacket & { idNotification: string };
type Claim = IdRow & { attempts: number; lease: string };
type LiveRow = RowDataPacket & PreferenceColumns & { idDevice: number; tokenHash: string; fcmToken: string; idReminder: number; idAktivitas: number; nowUtc: string };
export type DispatchReport = { due: number; expired: number; queued: number; accepted: number; retried: number; failed: number; skipped: number; deferred: number };

/** All times are compared by the MySQL server in UTC, not by device locale. */
export async function queueDueNotifications(): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT IGNORE INTO notification_deliveries
       (idReminder, idDevice, reminderRevision, status, attempts,
        nextAttemptAt, createdAt, updatedAt)
     SELECT r.idReminder, d.idDevice, r.revision, 'QUEUED', 0,
       UTC_TIMESTAMP(6), UTC_TIMESTAMP(6), UTC_TIMESTAMP(6)
     FROM activity_reminders r
     JOIN Aktivitas a ON a.idAktivitas = r.idAktivitas
     JOIN notification_devices d ON d.idPengguna = a.idPengguna
     WHERE r.status = 'DUE' AND r.dueAt IS NOT NULL AND a.status NOT IN ('DONE','CANCELLED')
       AND (r.expiresAt IS NULL OR r.expiresAt > UTC_TIMESTAMP(6))
       AND r.dueAt > DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 24 HOUR)
       AND (${liveDeviceSession}) AND d.active = 1 AND d.notificationPermission = 'GRANTED'
       AND d.fcmToken IS NOT NULL AND d.tokenHash IS NOT NULL`,
  );
  return result.affectedRows;
}

async function reclaimAndSkip(): Promise<number> {
  // A crashed lease may have spent an attempt; external delivery remains at-least-once.
  await pool.execute(
    `UPDATE notification_deliveries
     SET status = CASE WHEN attempts >= 5 THEN 'FAILED' ELSE 'RETRY' END,
         lastErrorCode = CASE WHEN attempts >= 5 THEN 'LEASE_ATTEMPTS_EXHAUSTED' ELSE lastErrorCode END,
         leaseUntil = NULL, nextAttemptAt = UTC_TIMESTAMP(6), updatedAt = UTC_TIMESTAMP(6)
     WHERE status = 'SENDING' AND leaseUntil <= UTC_TIMESTAMP(6)`,
  );
  const [result] = await pool.execute<ResultSetHeader>(
    `UPDATE notification_deliveries n
     JOIN activity_reminders r ON r.idReminder = n.idReminder
     JOIN Aktivitas a ON a.idAktivitas = r.idAktivitas
     JOIN notification_devices d ON d.idDevice = n.idDevice
     LEFT JOIN user_notification_preferences p ON p.idPengguna=a.idPengguna
     SET n.status = 'SKIPPED', n.leaseUntil = NULL, n.updatedAt = UTC_TIMESTAMP(6),
         n.lastErrorCode = CASE WHEN p.pushEnabled=0 THEN 'PUSH_DISABLED'
           WHEN p.activityRemindersEnabled=0 THEN 'ACTIVITY_REMINDERS_DISABLED' ELSE 'DELIVERY_INELIGIBLE' END
     WHERE n.status IN ('QUEUED', 'RETRY') AND
       (r.status <> 'DUE' OR r.revision <> n.reminderRevision OR r.dueAt IS NULL
        OR (r.expiresAt IS NOT NULL AND r.expiresAt <= UTC_TIMESTAMP(6))
        OR r.dueAt <= DATE_SUB(UTC_TIMESTAMP(6), INTERVAL 24 HOUR)
        OR a.status IN ('DONE','CANCELLED') OR a.idPengguna<>d.idPengguna
        OR NOT(${liveDeviceSession}) OR d.active <> 1 OR d.notificationPermission <> 'GRANTED'
        OR d.fcmToken IS NULL OR d.tokenHash IS NULL
        OR p.pushEnabled=0 OR p.activityRemindersEnabled=0)`,
  );
  return result.affectedRows;
}

// Claim one job at a time: a slow provider must not consume the lease of jobs
// waiting in memory. Lease timestamp is a compare-and-set fence on final writes.
async function claimOne(): Promise<Claim | null> {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [ids] = await c.query<IdRow[]>(
      `SELECT CAST(n.idNotification AS CHAR) AS idNotification FROM notification_deliveries n
       WHERE n.status IN ('QUEUED', 'RETRY') AND n.nextAttemptAt <= UTC_TIMESTAMP(6) AND n.attempts < ${MAX_ATTEMPTS}
       ORDER BY n.nextAttemptAt ASC,n.idNotification ASC LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!ids.length) { await c.commit(); return null; }
    const id = ids[0].idNotification;
    await c.execute(`UPDATE notification_deliveries SET status='SENDING',attempts=attempts+1,
       leaseUntil=DATE_ADD(UTC_TIMESTAMP(6), INTERVAL ${LEASE_SECONDS} SECOND),updatedAt=UTC_TIMESTAMP(6)
       WHERE idNotification=?`, [id]);
    const [rows] = await c.execute<Claim[]>(`SELECT CAST(idNotification AS CHAR) AS idNotification,attempts,
       DATE_FORMAT(leaseUntil,'%Y-%m-%d %H:%i:%s.%f') AS lease FROM notification_deliveries WHERE idNotification=?`, [id]);
    if (!rows[0]) throw Error("Claim disappeared");
    await c.commit(); return rows[0];
  } catch (error) { await c.rollback(); throw error; }
  finally { c.release(); }
}
const fence = "idNotification=? AND status='SENDING' AND leaseUntil=? AND attempts=?";
const fenceArgs = (c: Claim) => [c.idNotification,c.lease,c.attempts];
async function settleUnsent(c: Claim, code: string, defer = false): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(defer
    ? `UPDATE notification_deliveries SET status=CASE WHEN attempts=1 THEN 'QUEUED' ELSE 'RETRY' END,
        attempts=attempts-1,leaseUntil=NULL,lastErrorCode=?,nextAttemptAt=DATE_ADD(UTC_TIMESTAMP(6),INTERVAL ${QUIET_RECHECK_SECONDS} SECOND),updatedAt=UTC_TIMESTAMP(6)
        WHERE ${fence} AND leaseUntil>UTC_TIMESTAMP(6)`
    : `UPDATE notification_deliveries SET status='SKIPPED',attempts=attempts-1,leaseUntil=NULL,lastErrorCode=?,updatedAt=UTC_TIMESTAMP(6)
        WHERE ${fence} AND leaseUntil>UTC_TIMESTAMP(6)`, [code,...fenceArgs(c)]);
  return result.affectedRows;
}

export async function dispatchNotifications(sender: NotificationSender = notificationSenderFromEnv(), batchSize = 50): Promise<DispatchReport> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 200) throw new Error("batchSize must be 1-200");
  const { due, expired } = await processDueReminders();
  await pool.execute(`UPDATE notification_devices d SET active=0,fcmToken=NULL,tokenHash=NULL,notificationPermission='UNKNOWN',updatedAt=UTC_TIMESTAMP(6) WHERE d.active=1 AND NOT(${liveDeviceSession})`);
  const queued = await queueDueNotifications();
  let skipped = await reclaimAndSkip();
  let accepted = 0, retried = 0, failed = 0, deferred = 0;
  for (let i = 0; i < batchSize; i++) {
    const delivery = await claimOne(); if (!delivery) break;
    // Fetch current device/session/reminder AND account preferences together.
    // No DB lock is held across the network. In-flight sends cannot be recalled.
    const [rows] = await pool.execute<LiveRow[]>(`SELECT d.idDevice,d.tokenHash,d.fcmToken,r.idReminder,r.idAktivitas,
      DATE_FORMAT(UTC_TIMESTAMP(6),'%Y-%m-%dT%H:%i:%s.%fZ') AS nowUtc,${preferenceColumns}
      FROM notification_deliveries n JOIN notification_devices d ON d.idDevice=n.idDevice
      JOIN activity_reminders r ON r.idReminder=n.idReminder JOIN Aktivitas a ON a.idAktivitas=r.idAktivitas
      LEFT JOIN user_notification_preferences p ON p.idPengguna=a.idPengguna
      WHERE n.idNotification=? AND n.status='SENDING' AND n.leaseUntil=? AND n.attempts=? AND n.leaseUntil>UTC_TIMESTAMP(6)
      AND d.idPengguna=a.idPengguna AND d.active=1 AND d.notificationPermission='GRANTED' AND d.fcmToken IS NOT NULL AND d.tokenHash IS NOT NULL AND (${liveDeviceSession})
      AND r.status='DUE' AND r.revision=n.reminderRevision AND r.dueAt>DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 24 HOUR)
      AND (r.expiresAt IS NULL OR r.expiresAt>UTC_TIMESTAMP(6)) AND a.status NOT IN ('DONE','CANCELLED')`, fenceArgs(delivery));
    const live = rows[0];
    if (!live) { skipped += await settleUnsent(delivery,"DELIVERY_INELIGIBLE"); continue; }
    const p = decodePreferences(live);
    const decision = p ? evaluateNotificationPreferences(p,new Date(live.nowUtc)) : {action:"SKIP",code:"PREFERENCES_INVALID"} as const;
    if (decision.action === "DEFER") { deferred += await settleUnsent(delivery,decision.code,true); continue; }
    if (decision.action === "SKIP") { skipped += await settleUnsent(delivery,decision.code); continue; }
    let providerMessageId: string;
    try {
      providerMessageId = await sender({ token: live.fcmToken, title:"Pengingat SARA", body:"Anda memiliki pengingat aktivitas. Buka SARA untuk melihat detail.",
        data:{reminderId:String(live.idReminder),aktivitasId:String(live.idAktivitas),notificationId:delivery.idNotification} });
    } catch (error) {
      const e = error instanceof NotificationSendError ? error : new NotificationSendError("UNKNOWN_PROVIDER_ERROR",true);
      const retry = e.retryable && delivery.attempts < MAX_ATTEMPTS;
      const delay = Math.min(1800,30 * 2 ** Math.max(0,delivery.attempts-1));
      const [result] = await pool.execute<ResultSetHeader>(`UPDATE notification_deliveries SET status=?,lastErrorCode=?,leaseUntil=NULL,
        nextAttemptAt=DATE_ADD(UTC_TIMESTAMP(6),INTERVAL ? SECOND),updatedAt=UTC_TIMESTAMP(6) WHERE ${fence}`,
        [retry?"RETRY":"FAILED",e.code.slice(0,64),delay,...fenceArgs(delivery)]);
      if (result.affectedRows && e.invalidToken) await pool.execute(`UPDATE notification_devices SET active=0,fcmToken=NULL,tokenHash=NULL,updatedAt=UTC_TIMESTAMP(6) WHERE idDevice=? AND tokenHash=?`,[live.idDevice,live.tokenHash]);
      if (retry) retried += result.affectedRows; else failed += result.affectedRows;
      continue;
    }
    // A database error after successful provider send is not a provider error.
    // Leave recovery to the lease mechanism instead of falsely reporting failure.
    const [result] = await pool.execute<ResultSetHeader>(`UPDATE notification_deliveries SET status='ACCEPTED',providerMessageId=?,leaseUntil=NULL,lastErrorCode=NULL,updatedAt=UTC_TIMESTAMP(6) WHERE ${fence}`, [providerMessageId.slice(0,255),...fenceArgs(delivery)]);
    accepted += result.affectedRows;
  }
  return { due, expired, queued, accepted, retried, failed, skipped, deferred };
}

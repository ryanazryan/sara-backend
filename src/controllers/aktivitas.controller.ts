import { activeReminderColumn, activityReadModel, canTransitionActivity, cancelActiveActivityReminders, isActivityStatus, isTerminalActivity } from "../services/activity-lifecycle.service.js";
import type { Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import { lockScheduleOwner, shiftActiveReminders, ScheduleConsistencyConflict, utcMs } from "../services/schedule-consistency.service.js";
import { parseAktivitas, parseId } from "../validators/activity.validators.js";
import { activityOrders, activityWhere, parseActivitySearch } from "../validators/dashboard.validators.js";
import { readSnapshot } from "../services/read-snapshot.service.js";
import { parseActivityCreate } from "../validators/activity-create.validators.js";
import { isFutureReminder } from "../validators/reminder.validators.js";
import { historyCursor, attributeHistory } from "../services/history-actor.service.js";

type AktivitasRow = RowDataPacket & {
  idAktivitas: number;
  idKegiatan: number | null;
  namaAktivitas: string;
  waktuMulai: string | null;
  waktuSelesai: string | null;
  kategori: string | null;
  prioritas: string | null;
  lokasi: string | null;
  catatan: string | null;
  status: string;
  hasReminder?: number | boolean;
};

type ExistsRow = RowDataPacket & {
  found: number;
};

const columns = `
  idAktivitas,
  idKegiatan,
  namaAktivitas,
  DATE_FORMAT(waktuMulai, '%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,
  DATE_FORMAT(waktuSelesai, '%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,
  kategori,
  prioritas,
  lokasi,
  catatan,
  status
`;

function userId(res: Response): number {
  return res.locals.authUserId as number;
}

async function getOwned(id: number, owner: number): Promise<AktivitasRow | null> {
  const [rows] = await pool.execute<AktivitasRow[]>(
    `SELECT ${columns}, ${activeReminderColumn}
     FROM Aktivitas a
     WHERE idAktivitas = ?
       AND idPengguna = ?
     LIMIT 1`,
    [id, owner],
  );

  return rows[0] ? { ...rows[0], hasReminder: Boolean(rows[0].hasReminder) } : null;
}


export async function listAktivitas(req: Request, res: Response): Promise<void> {
  const parsed = parseActivitySearch(req.query);
  if (!parsed.ok) {
    res.status(422).json({ success: false, message: parsed.message });
    return;
  }
  const { limit, offset, sort } = parsed.data;
  const where = activityWhere(userId(res), parsed.data);
  const result = await readSnapshot(async (db) => {
    const [rows] = await db.execute<AktivitasRow[]>(
      `SELECT ${columns}, ${activeReminderColumn} FROM Aktivitas a WHERE ${where.sql} ORDER BY ${activityOrders[sort]} LIMIT ? OFFSET ?`,
      [...where.params, limit, offset],
    );
    const [counts] = await db.execute<(RowDataPacket & { total: number | string })[]>(
      `SELECT COUNT(*) AS total FROM Aktivitas a WHERE ${where.sql}`, where.params,
    );
    return { data: rows.map(activityReadModel), pagination: { limit, offset, count: rows.length, total: Number(counts[0]?.total ?? 0) } };
  });
  res.json({ success: true, ...result });
}

export async function readAktivitas(req: Request, res: Response): Promise<void> {
  const id = parseId(req.params.id);

  if (!id) {
    res.status(422).json({
      success: false,
      message: "Invalid Aktivitas ID",
    });
    return;
  }

  const row = await getOwned(id, userId(res));

  if (!row) {
    res.status(404).json({
      success: false,
      message: "Aktivitas not found",
    });
    return;
  }

  res.json({
    success: true,
    data: row,
  });
}

export async function createAktivitas(req: Request, res: Response): Promise<void> {
  const parsed = parseActivityCreate(req.body);
  if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
  const { activity: data, reminder } = parsed.data;
  if (!data.namaAktivitas) { res.status(422).json({ success: false, message: "namaAktivitas is required" }); return; }
  const connection = await pool.getConnection();
  let insertedId: number;
  let createdActivity: AktivitasRow;
  let createdReminder: { idReminder: number; idAktivitas: number; triggerAt: string; expiresAt: string | null; status: "PENDING" } | null = null;
  try {
    await connection.beginTransaction();
    if (!(await lockScheduleOwner(connection, userId(res)))) {
      await connection.rollback(); res.status(401).json({ success: false, message: "Invalid account" }); return;
    }
    if (data.idKegiatan !== null && data.idKegiatan !== undefined) {
      const [owned] = await connection.execute<ExistsRow[]>(
        "SELECT 1 AS found FROM Kegiatan WHERE idKegiatan = ? AND idPengguna = ? LIMIT 1", [data.idKegiatan, userId(res)]);
      if (!owned.length) {
        await connection.rollback();
        res.status(422).json({ success: false, message: "idKegiatan does not belong to current user" }); return;
      }
    }
    const cursor = await historyCursor(connection, userId(res));
    const [inserted] = await connection.execute<ResultSetHeader>(
      `INSERT INTO Aktivitas
       (idPengguna, idKegiatan, namaAktivitas, waktuMulai, waktuSelesai,
        kategori, prioritas, lokasi, catatan, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId(res), data.idKegiatan ?? null, data.namaAktivitas, data.waktuMulai ?? null,
        data.waktuSelesai ?? null, data.kategori ?? null, data.prioritas ?? null,
        data.lokasi ?? null, data.catatan ?? null, data.status ?? "TO DO"],
    );
    insertedId = inserted.insertId;
    await attributeHistory(connection, res, cursor, insertedId, "CREATED", "MANUAL");
    if (reminder) {
      // Recheck wall clock after obtaining the common schedule owner lock.
      if (!isFutureReminder(reminder.triggerAt, reminder.expiresAt)) {
        await connection.rollback(); res.status(422).json({ success: false, message: "Reminder trigger must be in future" }); return;
      }
      const [r] = await connection.execute<ResultSetHeader>(
        "INSERT INTO activity_reminders (idAktivitas, triggerAt, expiresAt, status, createdAt, updatedAt) VALUES (?, ?, ?, 'PENDING', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))",
        [insertedId, reminder.triggerAt, reminder.expiresAt],
      );
      const iso = (value: string) => value.replace(" ", "T") + "Z";
      createdReminder = { idReminder: r.insertId, idAktivitas: insertedId, triggerAt: iso(reminder.triggerAt),
        expiresAt: reminder.expiresAt === null ? null : iso(reminder.expiresAt), status: "PENDING" };
    }
    const [created] = await connection.execute<AktivitasRow[]>(
      `SELECT ${columns}, ${activeReminderColumn} FROM Aktivitas a WHERE idAktivitas = ? AND idPengguna = ?`, [insertedId, userId(res)],
    );
    if (!created[0]) throw new Error("Created activity could not be read");
    createdActivity = created[0];
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  res.status(201).json({ success: true, data: activityReadModel(createdActivity), ...(reminder === undefined ? {} : { reminder: createdReminder }) });
}

export async function updateAktivitas(req: Request, res: Response): Promise<void> {
  const id = parseId(req.params.id);
  if (!id) { res.status(422).json({ success: false, message: "Invalid Aktivitas ID" }); return; }
  const parsed = parseAktivitas(req.body, true);
  if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
  const entries = Object.entries(parsed.data).filter(([, value]) => value !== undefined);
  if (!entries.length) { res.status(422).json({ success: false, message: "No valid fields provided for update" }); return; }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    if (!(await lockScheduleOwner(connection, userId(res)))) {
      await connection.rollback(); res.status(401).json({ success: false, message: "Invalid account" }); return;
    }
    const [rows] = await connection.execute<AktivitasRow[]>(
      `SELECT ${columns} FROM Aktivitas WHERE idAktivitas = ? AND idPengguna = ? FOR UPDATE`, [id, userId(res)]);
    const existing = rows[0];
    if (!existing) {
      await connection.rollback(); res.status(404).json({ success: false, message: "Aktivitas not found" }); return;
    }
    if (parsed.data.idKegiatan != null) {
      const [owned] = await connection.execute<ExistsRow[]>(
        "SELECT 1 AS found FROM Kegiatan WHERE idKegiatan = ? AND idPengguna = ? LIMIT 1",
        [parsed.data.idKegiatan, userId(res)]);
      if (!owned.length) {
        await connection.rollback(); res.status(422).json({ success: false, message: "idKegiatan does not belong to current user" }); return;
      }
    }
    const nextStatus = parsed.data.status ?? existing.status;
    if (parsed.data.status !== undefined && (!isActivityStatus(nextStatus) || !canTransitionActivity(existing.status, nextStatus))) {
      await connection.rollback(); res.status(409).json({ success: false, code: "INVALID_STATUS_TRANSITION", message: "Reopen a terminal or legacy activity to TO DO first" }); return;
    }
    const start = parsed.data.waktuMulai === undefined ? existing.waktuMulai : parsed.data.waktuMulai;
    const end = parsed.data.waktuSelesai === undefined ? existing.waktuSelesai : parsed.data.waktuSelesai;
    if (start && end && utcMs(end) < utcMs(start)) {
      await connection.rollback(); res.status(422).json({ success: false, message: "waktuSelesai must not be earlier than waktuMulai" }); return;
    }
    try {
      if (isTerminalActivity(nextStatus)) await cancelActiveActivityReminders(connection, id);
      else await shiftActiveReminders(connection, id, existing.waktuMulai, start);
    } catch (error) {
      if (!(error instanceof ScheduleConsistencyConflict)) throw error;
      await connection.rollback();
      res.status(409).json({ success: false, code: error.code, message: error.message }); return;
    }
    const clause = entries.map(([field]) => `\`${field}\` = ?`).join(", ");
    const cursor = await historyCursor(connection, userId(res));
    await connection.execute(
      `UPDATE Aktivitas SET ${clause} WHERE idAktivitas = ? AND idPengguna = ?`,
      [...entries.map(([, value]) => value), id, userId(res)]);
    await attributeHistory(connection, res, cursor, id, "UPDATED", "MANUAL");
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  res.json({ success: true, data: await getOwned(id, userId(res)) });
}

export async function deleteAktivitas(req: Request, res: Response): Promise<void> {
  const id = parseId(req.params.id);
  if (!id) { res.status(422).json({ success: false, message: "Invalid Aktivitas ID" }); return; }
  const connection = await pool.getConnection();
  let affected = 0;
  try {
    await connection.beginTransaction();
    if (!(await lockScheduleOwner(connection, userId(res)))) {
      await connection.rollback(); res.status(401).json({ success: false, message: "Invalid account" }); return;
    }
    const cursor = await historyCursor(connection, userId(res));
    const [result] = await connection.execute<ResultSetHeader>(
      "DELETE FROM Aktivitas WHERE idAktivitas = ? AND idPengguna = ?", [id, userId(res)]);
    affected = result.affectedRows;
    if (affected) await attributeHistory(connection, res, cursor, id, "DELETED", "MANUAL");
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  if (!affected) { res.status(404).json({ success: false, message: "Aktivitas not found" }); return; }
  res.status(204).end();
}

import { createHash, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import type { PoolConnection } from "mysql2/promise";
import { writeLog } from "../utils/structured-logger.js";
import { Interpretation, interpretIndonesian, interpretIndonesianWithLLM, NlpProviderError, type Draft } from "../services/nlp.service.js";
import {
  parseNlpRequest, parseConfirmRequest, validInterpretationId,
} from "../validators/nlp.validators.js";
import { lockScheduleOwner } from "../services/schedule-consistency.service.js";
import { historyCursor, attributeHistory } from "../services/history-actor.service.js";
import { pointConflicts, suggestConflictOptions, type BusyActivity } from "../services/conversation-draft.service.js";

type InterpretationRow = RowDataPacket & {
  idInterpretation: string;
  state: "READY" | "NEEDS_CLARIFICATION" | "CONFIRMED";
  intent: string;
  structuredDraft: Draft | string;
  missingFields: string[] | string;
  issues: string[] | string;
  timeZone: string;
  referenceAt: string;
  expiresAt: string;
  supersededAt: string | null;
  confirmedHash: string | null;
  resultJson: unknown;
};
type ActivityRow = RowDataPacket & {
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
};
type ConflictRow = RowDataPacket & {
  idAktivitas: number;
  namaAktivitas: string;
  waktuMulai: string;
  waktuSelesai: string | null;
  status: string;
};

type OwnedRow = RowDataPacket & { found: number };
const owner = (res: Response): number => res.locals.authUserId as number;
const toSql = (value: string): string => value.replace("T", " ").replace("Z", "").slice(0, 19);
const asJson = <T>(value: T | string): T => typeof value === "string" ? JSON.parse(value) as T : value;
const sha = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const selectColumns = `idInterpretation, intent, state, structuredDraft, missingFields, issues, timeZone,
  DATE_FORMAT(referenceAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS referenceAt,
  DATE_FORMAT(expiresAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
  supersededAt, confirmedHash, resultJson`;
const activityColumns = `idAktivitas, idKegiatan, namaAktivitas,
  DATE_FORMAT(waktuMulai, '%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,
  DATE_FORMAT(waktuSelesai, '%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,
  kategori, prioritas, lokasi, catatan, status`;

export async function findConflictingActivities(
    idPengguna: number,
    waktuMulaiIso: string,
    connection?: PoolConnection,
  ): Promise<Array<{
    idAktivitas: number;
    namaAktivitas: string;
    waktuMulai: string;
    waktuSelesai: string | null;
    status: string;
  }>> {
    const targetSql = toSql(waktuMulaiIso);
    const [rows] = await (connection ?? pool).execute<ConflictRow[]>(
      `SELECT idAktivitas, namaAktivitas,
              DATE_FORMAT(waktuMulai, '%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,
              DATE_FORMAT(waktuSelesai, '%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,
              status
       FROM Aktivitas
       WHERE idPengguna = ?
         AND status <> 'CANCELLED'
         AND waktuMulai IS NOT NULL
         AND (
           (waktuSelesai IS NOT NULL AND waktuMulai <= ? AND waktuSelesai > ?)
           OR
           ((waktuSelesai IS NULL OR waktuSelesai <= waktuMulai) AND waktuMulai = ?)
         )${connection ? " FOR UPDATE" : ""}`,
      [idPengguna, targetSql, targetSql, targetSql],
    );
    return rows;
  }

function exposed(row: InterpretationRow): Record<string, unknown> {
  const state = row.supersededAt ? "SUPERSEDED" : row.state !== "CONFIRMED" && Date.parse(row.expiresAt) <= Date.now() ? "EXPIRED" : row.state;
  return {
    id: row.idInterpretation,
    intent: row.intent,
    state,
    structuredDraft: asJson<Draft>(row.structuredDraft),
    missingFields: asJson<string[]>(row.missingFields),
    issues: asJson<string[]>(row.issues),
    referenceAt: row.referenceAt,
    timeZone: row.timeZone,
    expiresAt: row.expiresAt,
    ...(row.state === "CONFIRMED" ? { result: asJson<unknown>(row.resultJson as string) } : {}),
  };
}

export async function parseNaturalLanguage(req: Request, res: Response): Promise<void> {
  const checked = parseNlpRequest(req.body);
  if (!checked.ok) {
    res.status(422).json({ success: false, message: checked.message });
    return;
  }
  const now = new Date();
  let data: Interpretation | null;
  try {
    data = await interpretIndonesianWithLLM(checked.data.text, checked.data.timeZone, now);
  } catch (error) {
    if (error instanceof NlpProviderError) {
      writeLog("warn", "nlp.provider_unavailable", { requestId: res.locals.requestId, errorType: error.name });
      res.status(503).json({
        success: false,
        code: "NLP_UNAVAILABLE",
        message: "AI parser service is temporarily unavailable.",
      });
      return;
    }
    throw error;
  }
  if (!data) {
    res.status(422).json({
      success: false,
      code: "INTENT_UNSUPPORTED",
      message: "Unsupported command. Try 'buat aktivitas ...' or 'ingatkan saya ...'.",
    });
    return;
  }
  // Explicit user notes are not sent to the model or inferred by it.
  if (checked.data.catatan !== undefined) data.structuredDraft.catatan = checked.data.catatan;
  const conflicts =
    data.state === "READY" && data.structuredDraft.waktuMulai
      ? await findConflictingActivities(owner(res), data.structuredDraft.waktuMulai)
      : [];

  const previewIssues =
    conflicts.length > 0
      ? [
          ...data.issues,
          `Jadwal berpotensi bentrok dengan ${conflicts.length} aktivitas lain (${conflicts.map((c) => c.namaAktivitas).join(", ")}).`,
        ]
      : data.issues;
  const id = randomUUID();
  const expires = new Date(now.getTime() + 15 * 60 * 1000);
  await pool.execute<ResultSetHeader>(
    `INSERT INTO nlp_interpretations
     (idInterpretation, idPengguna, intent, state, structuredDraft, missingFields, issues,
      timeZone, referenceAt, expiresAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, owner(res), data.intent, data.state, JSON.stringify(data.structuredDraft),
      JSON.stringify(data.missingFields), JSON.stringify(previewIssues),
      checked.data.timeZone, toSql(now.toISOString()), toSql(expires.toISOString())],
  );

  res.status(200).json({
    success: true,
    data: {
      id,
      intent: data.intent,
      state: data.state,
      structuredDraft: data.structuredDraft,
      missingFields: data.missingFields,
      issues: previewIssues,
      conflicts,
      referenceAt: data.referenceAt,
      timeZone: data.timeZone,
      expiresAt: expires.toISOString(),
    },
  });
}

async function findOwned(id: string, idPengguna: number): Promise<InterpretationRow | null> {
  const [rows] = await pool.execute<InterpretationRow[]>(
    `SELECT ${selectColumns} FROM nlp_interpretations
     WHERE idInterpretation = ? AND idPengguna = ? LIMIT 1`, [id, idPengguna],
  );
  return rows[0] ?? null;
}

export async function readInterpretation(req: Request, res: Response): Promise<void> {
  if (!validInterpretationId(req.params.id)) {
    res.status(422).json({ success: false, message: "Invalid interpretation ID" });
    return;
  }
  const row = await findOwned(req.params.id, owner(res));
  if (!row) {
    res.status(404).json({ success: false, message: "Interpretation not found" });
    return;
  }
  res.json({ success: true, data: exposed(row) });
}

export async function confirmInterpretation(req: Request, res: Response): Promise<void> {
  if (!validInterpretationId(req.params.id)) {
    res.status(422).json({ success: false, message: "Invalid interpretation ID" });
    return;
  }
  const checked = parseConfirmRequest(req.body);
  if (!checked.ok) {
    res.status(422).json({ success: false, message: checked.message });
    return;
  }
  const hash = sha(checked.data.overrides);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    // Use the same owner lock as Aktivitas CRUD and Smart Assistance.
    if (!(await lockScheduleOwner(connection, owner(res)))) {
      await connection.rollback();
      res.status(401).json({ success: false, message: "Invalid account" }); return;
    }
    // MySQL row lock serializes concurrent confirm calls. No duplicate activity.
    const [rows] = await connection.execute<InterpretationRow[]>(
      `SELECT ${selectColumns} FROM nlp_interpretations
       WHERE idInterpretation = ? AND idPengguna = ? FOR UPDATE`,
      [req.params.id, owner(res)],
    );
    const row = rows[0];
    if (!row) {
      await connection.rollback();
      res.status(404).json({ success: false, message: "Interpretation not found" });
      return;
    }
    if (row.state === "CONFIRMED") {
      await connection.rollback();
      if (row.confirmedHash !== hash) {
        res.status(409).json({ success: false, code: "CONFIRM_PAYLOAD_CONFLICT",
          message: "Interpretation already confirmed with different overrides" });
        return;
      }
      res.json({ success: true, replayed: true, data: asJson<unknown>(row.resultJson as string) });
      return;
    }
    if (row.supersededAt) {
      await connection.rollback();
      res.status(409).json({ success: false, code: "DRAFT_SUPERSEDED", message: "Draft was replaced; reload the conversation" });
      return;
    }
    if (Date.parse(row.expiresAt) <= Date.now()) {
      await connection.rollback();
      res.status(409).json({ success: false, code: "DRAFT_EXPIRED", message: "Interpretation expired; parse the command again" });
      return;
    }
    if (row.state !== "READY") {
      await connection.rollback();
      res.status(409).json({ success: false, code: "DRAFT_NOT_READY", message: "Ambiguous command; rephrase and parse again" });
      return;
    }
    const original = asJson<Draft>(row.structuredDraft);
    const override = checked.data.overrides;
    if (original.reminderTriggerAt && override.waktuMulai !== undefined && override.reminderTriggerAt === undefined) {
      await connection.rollback();
      res.status(422).json({ success: false,
        message: "Changing activity time requires an explicit reminderTriggerAt override (or null)" });
      return;
    }
    const draft = { ...original, ...override };
    if (!draft.namaAktivitas || draft.namaAktivitas.trim().length > 200) {
      await connection.rollback();
      res.status(422).json({ success: false, message: "Invalid activity name" });
      return;
    }
    if (draft.waktuMulai && Date.parse(draft.waktuMulai) <= Date.now()) {
      await connection.rollback();
      res.status(422).json({ success: false, message: "Activity time must be in the future" });
      return;
    }
    if (draft.reminderTriggerAt && (!draft.waktuMulai || Date.parse(draft.reminderTriggerAt) <= Date.now() || Date.parse(draft.reminderTriggerAt) > Date.parse(draft.waktuMulai))) {
      await connection.rollback();
      res.status(422).json({ success: false, message: "Reminder requires scheduled activity and future trigger at or before start" });
      return;
    }
    if (draft.idKegiatan !== null) {
      const [owned] = await connection.execute<OwnedRow[]>(
        `SELECT 1 AS found FROM Kegiatan WHERE idKegiatan = ? AND idPengguna = ? FOR UPDATE`,
        [draft.idKegiatan, owner(res)],
      );
      if (!owned.length) {
        await connection.rollback();
        res.status(422).json({ success: false, message: "idKegiatan does not belong to current user" });
        return;
      }
    }
    // Recheck the FINAL (possibly overridden) start under the common owner lock.
    // A conflict observed after preview must not silently create another activity.
    if (draft.waktuMulai && (await findConflictingActivities(owner(res), draft.waktuMulai, connection)).length > 0) {
      await connection.rollback();
      res.status(409).json({ success: false, code: "SCHEDULE_CONFLICT", message: "Schedule conflict; choose another time and try again" });
      return;
    }
    const cursor = await historyCursor(connection, owner(res));
    const [inserted] = await connection.execute<ResultSetHeader>(
      `INSERT INTO Aktivitas (idPengguna, idKegiatan, namaAktivitas, waktuMulai, catatan, status)
       VALUES (?, ?, ?, ?, ?, 'TO DO')`,
      [owner(res), draft.idKegiatan, draft.namaAktivitas, draft.waktuMulai ? toSql(draft.waktuMulai) : null, draft.catatan ?? null],
    );
    await attributeHistory(connection, res, cursor, inserted.insertId, "CREATED", "NLP_CONFIRM", row.idInterpretation);
    let reminderId: number | null = null;
    if (draft.reminderTriggerAt) {
      const [r] = await connection.execute<ResultSetHeader>(
        `INSERT INTO activity_reminders (idAktivitas, triggerAt, expiresAt, status, createdAt, updatedAt)
         VALUES (?, ?, NULL, 'PENDING', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
        [inserted.insertId, toSql(draft.reminderTriggerAt)],
      );
      reminderId = r.insertId;
    }
    const [activities] = await connection.execute<ActivityRow[]>(
      `SELECT ${activityColumns} FROM Aktivitas WHERE idAktivitas = ? AND idPengguna = ?`,
      [inserted.insertId, owner(res)],
    );
    const result = { interpretationId: row.idInterpretation,
      activity: activities[0], reminder: reminderId === null ? null : { idReminder: reminderId,
        idAktivitas: inserted.insertId, triggerAt: draft.reminderTriggerAt, status: "PENDING" } };
    await connection.execute(
      `UPDATE nlp_interpretations SET state = 'CONFIRMED', confirmedAt = UTC_TIMESTAMP(6),
       confirmedHash = ?, resultJson = ? WHERE idInterpretation = ? AND idPengguna = ?`,
      [hash, JSON.stringify(result), row.idInterpretation, owner(res)],
    );
    await connection.commit();
    res.status(201).json({ success: true, replayed: false, data: result });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function readInterpretationConflicts(req: Request, res: Response): Promise<void> {
  if (!validInterpretationId(req.params.id)) { res.status(422).json({success:false,message:"Invalid interpretation ID"});return; }
  const row=await findOwned(req.params.id,owner(res));
  if (!row) { res.status(404).json({success:false,message:"Interpretation not found"});return; }
  const draft=asJson<Draft>(row.structuredDraft),now=Date.now();
  if (row.supersededAt || row.state!=="READY" || Date.parse(row.expiresAt)<=now || !draft.waktuMulai || Date.parse(draft.waktuMulai)<=now) {
    res.status(409).json({success:false,code:"DRAFT_NOT_SCHEDULABLE",message:"Requires an active future scheduled draft"});return;
  }
  const start=Date.parse(draft.waktuMulai),end=new Date(start+48*3600000);
  if(!Number.isFinite(start)||!Number.isFinite(end.getTime())||end.getUTCFullYear()>9999){res.status(422).json({success:false,message:"Invalid schedule range"});return;}
  const from=toSql(draft.waktuMulai),to=toSql(end.toISOString());
  const [busy]=await pool.execute<(RowDataPacket&BusyActivity)[]>(`SELECT idAktivitas,namaAktivitas,
    DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,status
    FROM Aktivitas WHERE idPengguna=? AND status <> 'CANCELLED' AND waktuMulai<=? AND (waktuMulai>=? OR waktuSelesai>?) ORDER BY waktuMulai,idAktivitas LIMIT 1001`,[owner(res),to,from,from]);
  if(busy.length>1000){res.status(409).json({success:false,code:"SCHEDULE_TOO_DENSE",message:"Choose a time manually"});return;}
  res.json({success:true,data:{interpretationId:row.idInterpretation,conflicts:pointConflicts(busy,start),options:suggestConflictOptions(busy,draft.waktuMulai,draft.reminderTriggerAt,now),advisory:true}});
}

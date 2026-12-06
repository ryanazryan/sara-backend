import type { Response } from "express";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
export type ActorSource = "MANUAL" | "NLP_CONFIRM" | "SMART_CONFIRM";
// Call only inside the activity mutation transaction, after locking its owner.
// Existing triggers write the history row in the same transaction. No pooled
// session variables, no new trigger, no attribution of pre-existing records.
export async function historyCursor(db: PoolConnection, owner: number): Promise<string> {
  const [rows] = await db.execute<(RowDataPacket & { cursorId: string })[]>(
    "SELECT CAST(COALESCE(MAX(idHistory),0) AS CHAR) AS cursorId FROM aktivitas_history WHERE idPengguna = ?", [owner]);
  return rows[0].cursorId;
}
export async function attributeHistory(db: PoolConnection, res: Response, cursor: string, activityId: number,
  event: "CREATED" | "UPDATED" | "DELETED", source: ActorSource, referenceId: string | null = null): Promise<void> {
  const owner = res.locals.authUserId as number;
  const requestId = typeof res.locals.requestId === "string" ? res.locals.requestId : null;
  const [r] = await db.execute<ResultSetHeader>(`UPDATE aktivitas_history
    SET actorIdPengguna = ?, actorSource = ?, requestId = ?, actorReferenceId = ?
    WHERE idPengguna = ? AND idAktivitas = ? AND idHistory > CAST(? AS UNSIGNED) AND eventType = ? AND actorSource = 'UNKNOWN'`,
    [owner, source, requestId, referenceId, owner, activityId, cursor, event]);
  if (r.affectedRows !== 1) throw new Error("Activity mutation must produce exactly one fresh history row");
}

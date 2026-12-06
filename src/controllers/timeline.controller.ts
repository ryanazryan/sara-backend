import type { Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import { parsePagination } from "../validators/activity.validators.js";
import { readSnapshot } from "../services/read-snapshot.service.js";

// Use one snapshot and one stable sort across both sources. Never expose another owner's events.
export async function listTimeline(req:Request,res:Response):Promise<void>{
  const paging=parsePagination(req.query);
  if(!paging.ok || Object.keys(req.query).some(k=>k!=="limit"&&k!=="offset")){res.status(422).json({success:false,message:"Invalid timeline pagination"});return;}
  const {limit,offset}=paging.data,owner=res.locals.authUserId as number;
  const result=await readSnapshot(async db=>{
    const [rows]=await db.execute<RowDataPacket[]>(`SELECT CONCAT(source,':',CAST(eventId AS CHAR)) AS id, source, eventType,idAktivitas,title,actorSource,
      DATE_FORMAT(occurredAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS occurredAt
      FROM (
        SELECT 'ACTIVITY' AS source,h.idHistory AS eventId,h.idAktivitas,
          CASE WHEN h.eventType='UPDATED' AND h.newStatus='DONE' AND NOT(h.oldStatus <=> h.newStatus) THEN 'ACTIVITY_COMPLETED'
               WHEN h.eventType='UPDATED' AND h.newStatus='CANCELLED' AND NOT(h.oldStatus <=> h.newStatus) THEN 'ACTIVITY_CANCELLED'
               ELSE CONCAT('ACTIVITY_',h.eventType) END AS eventType,
          CAST(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(h.changes,'$.after.namaAktivitas')),JSON_UNQUOTE(JSON_EXTRACT(h.changes,'$.before.namaAktivitas')),'Aktivitas') AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_unicode_ci AS title,
          h.actorSource,h.occurredAt
        FROM aktivitas_history h WHERE h.idPengguna=?
        UNION ALL
        SELECT 'REMINDER',i.idInbox,a.idAktivitas,'REMINDER_DUE',a.namaAktivitas COLLATE utf8mb4_unicode_ci,'SYSTEM',i.occurredAt
        FROM notification_inbox i JOIN activity_reminders r ON r.idReminder=i.idReminder
        JOIN Aktivitas a ON a.idAktivitas=r.idAktivitas WHERE a.idPengguna=?
      ) events ORDER BY occurredAt DESC,source DESC,eventId DESC LIMIT ? OFFSET ?`,[owner,owner,limit,offset]);
    const [counts]=await db.execute<(RowDataPacket&{total:number|string})[]>(`SELECT ((SELECT COUNT(*) FROM aktivitas_history WHERE idPengguna=?)+(SELECT COUNT(*) FROM notification_inbox i JOIN activity_reminders r ON r.idReminder=i.idReminder JOIN Aktivitas a ON a.idAktivitas=r.idAktivitas WHERE a.idPengguna=?)) AS total`,[owner,owner]);
    return {data:rows,pagination:{limit,offset,count:rows.length,total:Number(counts[0].total)}};
  });
  res.json({success:true,...result});
}

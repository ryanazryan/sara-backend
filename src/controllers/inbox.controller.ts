import type { Request,Response } from "express";
import type { ResultSetHeader,RowDataPacket } from "mysql2";
import pool from "../config/database.js";
import { parseInboxId,parseInboxQuery } from "../validators/dashboard.validators.js";
import { readSnapshot } from "../services/read-snapshot.service.js";
import { inboxFrom,unreadInboxCount } from "../services/inbox.service.js";
const owner=(res:Response)=>res.locals.authUserId as number;
const columns=`CAST(i.idInbox AS CHAR) AS idInbox,i.idReminder,r.idAktivitas,i.reminderRevision,a.namaAktivitas AS title,DATE_FORMAT(i.triggerAt,'%Y-%m-%dT%H:%i:%sZ') AS triggerAt,DATE_FORMAT(i.occurredAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS occurredAt,DATE_FORMAT(i.readAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS readAt,r.status AS reminderStatus`;
const emptyBody=(v:unknown)=>v===undefined||(v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===0);
export async function listInbox(req:Request,res:Response):Promise<void>{
  const p=parseInboxQuery(req.query);if(!p.ok){res.status(422).json({success:false,message:p.message});return;}
  const {limit,offset,read}=p.data;
  const result=await readSnapshot(async db=>{
    const filter=read==="unread"?" AND i.readAt IS NULL":read==="read"?" AND i.readAt IS NOT NULL":"";
    const [rows]=await db.execute<RowDataPacket[]>(`SELECT ${columns} FROM ${inboxFrom} WHERE a.idPengguna=?${filter} ORDER BY i.occurredAt DESC,i.idInbox DESC LIMIT ? OFFSET ?`,[owner(res),limit,offset]);
    const [counts]=await db.execute<(RowDataPacket&{total:number|string})[]>(`SELECT COUNT(*) AS total FROM ${inboxFrom} WHERE a.idPengguna=?${filter}`,[owner(res)]);
    return {data:rows,pagination:{limit,offset,count:rows.length,total:Number(counts[0]?.total??0)},unreadCount:await unreadInboxCount(db,owner(res))};
  });
  res.json({success:true,...result});
}
export async function markInboxRead(req:Request,res:Response):Promise<void>{
  const id=parseInboxId(req.params.id);
  if(!id||!emptyBody(req.body)){res.status(422).json({success:false,message:"Invalid inbox ID or body"});return;}
  await pool.execute(`UPDATE ${inboxFrom} SET i.readAt=COALESCE(i.readAt,UTC_TIMESTAMP(6)) WHERE a.idPengguna=? AND i.idInbox=CAST(? AS UNSIGNED)`,[owner(res),id]);
  const [rows]=await pool.execute<RowDataPacket[]>(`SELECT ${columns} FROM ${inboxFrom} WHERE a.idPengguna=? AND i.idInbox=CAST(? AS UNSIGNED)`,[owner(res),id]);
  if(!rows[0]){res.status(404).json({success:false,message:"Notification not found"});return;}
  res.json({success:true,data:rows[0]});
}
export async function markAllInboxRead(req:Request,res:Response):Promise<void>{
  if(!emptyBody(req.body)){res.status(422).json({success:false,message:"Invalid body"});return;}
  const [result]=await pool.execute<ResultSetHeader>(`UPDATE ${inboxFrom} SET i.readAt=UTC_TIMESTAMP(6) WHERE a.idPengguna=? AND i.readAt IS NULL`,[owner(res)]);
  res.json({success:true,data:{markedRead:result.affectedRows}});
}

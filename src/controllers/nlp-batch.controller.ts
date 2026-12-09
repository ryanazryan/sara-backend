import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { parseBatchWithGemini, BatchParseError, type BatchDraftItem } from "../services/nlp-batch.service.js";
import { BatchConfirmationError, confirmationHash, prepareSelection, internalConflicts, ensureNoInternalConflicts } from "../services/nlp-batch-confirm.service.js";
import { parseBatchRequest, parseBatchConfirmRequest, BATCH_EXPIRY_MS } from "../validators/nlp-batch.validators.js";
import { validInterpretationId } from "../validators/nlp.validators.js";
import { busyEndSql, busyStatusSql } from "../services/schedule-conflict.service.js";
import { lockScheduleOwner } from "../services/schedule-consistency.service.js";
import { historyCursor, attributeHistory } from "../services/history-actor.service.js";

const MAX_ACTIVE_BATCHES=30, MAX_CONFLICTS=100;
type BatchRow=RowDataPacket & { idBatch:string; state:"PENDING"|"CONFIRMED"; draftsJson:unknown; timeZone:string; referenceAt:string; expiresAt:string; confirmedHash:string|null; resultJson:unknown };
type Conflict=RowDataPacket & { idAktivitas:number; namaAktivitas:string; waktuMulai:string; waktuSelesai:string|null; status:string };
type Activity=RowDataPacket & { idAktivitas:number; idKegiatan:number|null; namaAktivitas:string; waktuMulai:string|null; waktuSelesai:string|null; kategori:string|null; prioritas:string|null; lokasi:string|null; catatan:string|null; status:string };
const columns=`idBatch,state,draftsJson,timeZone,DATE_FORMAT(referenceAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS referenceAt,DATE_FORMAT(expiresAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,confirmedHash,resultJson`;
const activityColumns=`idAktivitas,idKegiatan,namaAktivitas,DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,kategori,prioritas,lokasi,catatan,status`;
const uid=(res:Response)=>res.locals.authUserId as number;
const sql=(iso:string)=>iso.replace("T"," ").replace(/Z$/,"");
const json=<T>(value:unknown):T=>typeof value==="string"?JSON.parse(value) as T:value as T;
function fail(status:number,code:string,message:string):never {throw new BatchConfirmationError(status,code,message);}
function batchId(req:Request):string {const value=req.params.id;if(!validInterpretationId(value))return fail(422,"INVALID_BATCH_ID","Invalid batch ID");return value.toLowerCase();}
async function respond(res:Response,fn:()=>Promise<void>):Promise<void>{try{await fn();}catch(e){if(e instanceof BatchConfirmationError||e instanceof BatchParseError){res.status(e.status).json({success:false,code:e.code,message:e.message});return;}throw e;}}
async function transaction<T>(owner:number,fn:(db:PoolConnection)=>Promise<T>):Promise<T>{
  const db=await pool.getConnection();
  try {await db.beginTransaction();if(!await lockScheduleOwner(db,owner))fail(401,"INVALID_ACCOUNT","Invalid account");const value=await fn(db);await db.commit();return value;}
  catch(e){await db.rollback();throw e;}finally{db.release();}
}
async function owned(id:string,owner:number,db?:PoolConnection):Promise<BatchRow>{
  const [rows]=await (db??pool).execute<BatchRow[]>(`SELECT ${columns} FROM nlp_batch_interpretations WHERE idBatch=? AND idPengguna=?${db?" FOR UPDATE":""}`,[id,owner]);
  return rows[0]??fail(404,"BATCH_NOT_FOUND","Batch interpretation not found");
}
async function conflicts(owner:number,start:string,db?:PoolConnection):Promise<Conflict[]>{
  const [rows]=await (db??pool).execute<Conflict[]>(`SELECT idAktivitas,namaAktivitas,DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,status FROM Aktivitas WHERE idPengguna=? AND ${busyStatusSql} AND waktuMulai IS NOT NULL AND waktuMulai<DATE_ADD(?,INTERVAL 15 MINUTE) AND (${busyEndSql})>? ORDER BY waktuMulai,idAktivitas LIMIT ${MAX_CONFLICTS+1}${db?" FOR UPDATE":""}`,[owner,sql(start),sql(start)]);
  if(rows.length>MAX_CONFLICTS)fail(409,"SCHEDULE_TOO_DENSE","Choose a time manually");return rows;
}
async function exposed(row:BatchRow,owner:number,db?:PoolConnection){
  const state=row.state==="CONFIRMED"?"CONFIRMED":Date.parse(row.expiresAt)<=Date.now()?"EXPIRED":"PENDING";
  const drafts=json<BatchDraftItem[]>(row.draftsJson);
  const active=state==="PENDING";
  const internal=internalConflicts(drafts.filter(d=>d.state==="READY"));
  const activities: Array<BatchDraftItem & {conflicts:Conflict[];conflictingItemIds:string[]}>=[];
  for(const item of drafts) activities.push({...item,conflicts:active&&item.state==="READY"&&item.structuredDraft.waktuMulai?await conflicts(owner,item.structuredDraft.waktuMulai,db):[],conflictingItemIds:active?(internal[item.itemId]??[]):[]});
  return {id:row.idBatch,intent:"CREATE_ACTIVITIES",state,timeZone:row.timeZone,referenceAt:row.referenceAt,expiresAt:row.expiresAt,activities,requiresConfirmation:active,...(state==="CONFIRMED"?{result:json<unknown>(row.resultJson)}:{})};
}
export async function parseBatch(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const checked=parseBatchRequest(req.body);if(!checked.ok)return fail(422,"INVALID_INPUT",checked.message);
  // Never hold an owner lock during an external provider request.
  const now=new Date(), preview=await parseBatchWithGemini(checked.data,now), id=randomUUID(), owner=uid(res), expiry=new Date(now.getTime()+BATCH_EXPIRY_MS);
  const data=await transaction(owner,async db=>{
    const [counts]=await db.execute<(RowDataPacket&{total:number|string})[]>("SELECT COUNT(*) AS total FROM nlp_batch_interpretations WHERE idPengguna=? AND state='PENDING' AND expiresAt>UTC_TIMESTAMP(6)",[owner]);
    if(Number(counts[0].total)>=MAX_ACTIVE_BATCHES)fail(409,"BATCH_LIMIT","Finish or let existing batch drafts expire first");
    await db.execute("INSERT INTO nlp_batch_interpretations(idBatch,idPengguna,state,draftsJson,timeZone,referenceAt,expiresAt) VALUES (?,?,'PENDING',?,?,?,?)",[id,owner,JSON.stringify(preview.activities),preview.timeZone,sql(preview.referenceAt),sql(expiry.toISOString())]);
    return exposed(await owned(id,owner,db),owner,db);
  });res.status(200).json({success:true,data});
});}
export async function readBatch(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const owner=uid(res);const data=await exposed(await owned(batchId(req),owner),owner);res.json({success:true,data});
});}
export async function confirmBatch(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const id=batchId(req),owner=uid(res),checked=parseBatchConfirmRequest(req.body);if(!checked.ok)return fail(422,"INVALID_SELECTION",checked.message);
  const hash=confirmationHash(checked.data);
  const result=await transaction(owner,async db=>{
    const row=await owned(id,owner,db);
    if(row.state==="CONFIRMED"){
      if(row.confirmedHash!==hash)fail(409,"CONFIRM_PAYLOAD_CONFLICT","Batch already confirmed with a different selection or overrides");
      return {replayed:true,data:json<unknown>(row.resultJson)};
    }
    if(Date.parse(row.expiresAt)<=Date.now())fail(409,"DRAFT_EXPIRED","Batch interpretation expired; parse again");
    const selected=prepareSelection(json<BatchDraftItem[]>(row.draftsJson),checked.data,Date.now());
    ensureNoInternalConflicts(selected);
    // Validate every selected item before the first write, under the same owner lock.
    for(const {structuredDraft:d} of selected){
      if(d.idKegiatan!==null){const [groups]: [RowDataPacket[],unknown]=await db.execute<RowDataPacket[]>("SELECT 1 FROM Kegiatan WHERE idPengguna=? AND idKegiatan=? FOR UPDATE",[owner,d.idKegiatan]);if(!groups.length)fail(422,"INVALID_GROUP","idKegiatan does not belong to current user");}
      if(d.waktuMulai&&(await conflicts(owner,d.waktuMulai,db)).length)fail(409,"SCHEDULE_CONFLICT","Selected activity overlaps an existing schedule");
    }
    const created: Array<{itemId:string;activity:Activity;reminder:null|{idReminder:number;idAktivitas:number;triggerAt:string;status:"PENDING"}}>=[];
    for(const {itemId,structuredDraft:d} of selected){
      const now=Date.now();if(Date.parse(row.expiresAt)<=now)fail(409,"DRAFT_EXPIRED","Batch interpretation expired; parse again");
      if((d.waktuMulai&&Date.parse(d.waktuMulai)<=now)||(d.reminderTriggerAt&&Date.parse(d.reminderTriggerAt)<=now))fail(422,"INVALID_REVISION","Activity or reminder time is no longer in the future");
      const cursor=await historyCursor(db,owner);
      const [inserted]: [ResultSetHeader,unknown]=await db.execute<ResultSetHeader>("INSERT INTO Aktivitas(idPengguna,idKegiatan,namaAktivitas,waktuMulai,catatan,status) VALUES (?,?,?,?,?,'TO DO')",[owner,d.idKegiatan,d.namaAktivitas,d.waktuMulai?sql(d.waktuMulai):null,d.catatan??null]);
      await attributeHistory(db,res,cursor,inserted.insertId,"CREATED","NLP_CONFIRM",id);
      let reminder:null|{idReminder:number;idAktivitas:number;triggerAt:string;status:"PENDING"}=null;
      if(d.reminderTriggerAt){const [r]: [ResultSetHeader,unknown]=await db.execute<ResultSetHeader>("INSERT INTO activity_reminders(idAktivitas,triggerAt,expiresAt,status,createdAt,updatedAt) VALUES (?,?,NULL,'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[inserted.insertId,sql(d.reminderTriggerAt)]);reminder={idReminder:r.insertId,idAktivitas:inserted.insertId,triggerAt:d.reminderTriggerAt,status:"PENDING"};}
      const [activities]: [Activity[],unknown]=await db.execute<Activity[]>(`SELECT ${activityColumns} FROM Aktivitas WHERE idAktivitas=? AND idPengguna=?`,[inserted.insertId,owner]);if(!activities[0])throw Error("Created activity could not be read");
      created.push({itemId,activity:activities[0],reminder});
    }
    const data={batchId:id,activities:created};
    const [updated]=await db.execute<ResultSetHeader>("UPDATE nlp_batch_interpretations SET state='CONFIRMED',confirmedAt=UTC_TIMESTAMP(6),confirmedHash=?,resultJson=? WHERE idBatch=? AND idPengguna=? AND state='PENDING'",[hash,JSON.stringify(data),id,owner]);
    if(updated.affectedRows!==1)throw Error("Batch confirmation state changed unexpectedly");
    return {replayed:false,data};
  });res.status(result.replayed?200:201).json({success:true,...result});
});}

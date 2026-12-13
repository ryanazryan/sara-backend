import { randomUUID } from "node:crypto";
import type { Request,Response } from "express";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { lockScheduleOwner } from "../services/schedule-consistency.service.js";
import { interpretIndonesianWithLLM, NlpProviderError } from "../services/nlp.service.js";
import { reviseDraft, type RevisedDraft, type ConversationDraft } from "../services/conversation-draft.service.js";
import { parseConversationCreate,parseConversationMessage,parseConversationRevision } from "../validators/conversation.validators.js";
import { validInterpretationId } from "../validators/nlp.validators.js";
import { parsePagination } from "../validators/activity.validators.js";
import { findConflictingActivities } from "./nlp.controller.js";
import { interpretConversationTurnWithLLM } from "../services/nlp.service.js";
import { parseConversationTurnRequest } from "../validators/conversation-turn.validators.js";
import { executeConversationTurn } from "../services/conversation-turn.service.js";
import type { TurnRuntimeDeps } from "../services/conversation-turn.service.js";
import type { BusyActivity } from "../services/conversation-draft.service.js";
const MAX_THREADS=100, MAX_MESSAGES=100;
const owner=(res:Response)=>{const v=Number(res.locals?.authUserId);if(!Number.isSafeInteger(v)||v<=0)fail(401,"UNAUTHORIZED","Authentication required");return v;};
const json=<T>(v:unknown):T=>typeof v==="string"?JSON.parse(v) as T:v as T;
const sqlDate=(s:string)=>s.slice(0,19).replace("T"," ");
class ThreadError extends Error { constructor(public status:number,public code:string,message:string){super(message);} }
const fail=(status:number,code:string,message:string):never=>{throw new ThreadError(status,code,message);};
async function respond(res:Response,fn:()=>Promise<void>):Promise<void>{try{await fn();}catch(e){if(e instanceof ThreadError){res.status(e.status).json({success:false,code:e.code,message:e.message});return;}const errObj=e as {statusCode?:unknown;code?:unknown;message?:unknown};if(typeof errObj?.statusCode==="number"){res.status(errObj.statusCode).json({success:false,code:typeof errObj.code==="string"?errObj.code:"CONFLICT",message:errObj instanceof Error?errObj.message:String(errObj.message??"Request failed")});return;}throw e;}}
async function transaction<T>(id:number,fn:(db:PoolConnection)=>Promise<T>):Promise<T>{
  const db=await pool.getConnection();
  try{await db.beginTransaction();if(!await lockScheduleOwner(db,id))fail(401,"INVALID_ACCOUNT","Invalid account");const result=await fn(db);await db.commit();return result;}catch(e){await db.rollback();throw e;}finally{db.release();}
}
type Thread=RowDataPacket&{idConversation:string;title:string;timeZone:string;activeInterpretationId:string|null;createdAt:string;updatedAt:string};
type Stored=RowDataPacket&{idInterpretation:string;state:string;structuredDraft:unknown;missingFields:unknown;issues:unknown;referenceAt:string;expiresAt:string;supersededAt:string|null;resultJson:unknown};
const threadColumns=`idConversation,title,timeZone,activeInterpretationId,DATE_FORMAT(createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(updatedAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt`;
const draftColumns=`idInterpretation,state,structuredDraft,missingFields,issues,DATE_FORMAT(referenceAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS referenceAt,DATE_FORMAT(expiresAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,DATE_FORMAT(supersededAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS supersededAt,resultJson`;
function validId(id:unknown):string{if(!validInterpretationId(id))return fail(422,"INVALID_ID","Invalid conversation ID");return id;}
async function thread(id:string,uid:number,db?:PoolConnection):Promise<Thread>{const [rows]=await (db??pool).execute<Thread[]>(`SELECT ${threadColumns} FROM ai_conversations WHERE idConversation=? AND idPengguna=?${db?" FOR UPDATE":""}`,[id,uid]);return rows[0]??fail(404,"CONVERSATION_NOT_FOUND","Conversation not found");}
async function current(t:Thread,uid:number,db?:PoolConnection):Promise<Stored|null>{if(t.activeInterpretationId===null)return null;const [rows]=await (db??pool).execute<Stored[]>(`SELECT ${draftColumns} FROM nlp_interpretations WHERE idInterpretation=? AND idPengguna=?${db?" FOR UPDATE":""}`,[t.activeInterpretationId,uid]);return rows[0]??fail(409,"DRAFT_UNAVAILABLE","Active draft unavailable");}
function publicDraft(row:Stored|null){if(!row)return null;return {id:row.idInterpretation,state:row.supersededAt?"SUPERSEDED":row.state!=="CONFIRMED"&&Date.parse(row.expiresAt)<=Date.now()?"EXPIRED":row.state,structuredDraft:json<ConversationDraft>(row.structuredDraft),missingFields:json<string[]>(row.missingFields),issues:json<string[]>(row.issues),referenceAt:row.referenceAt,expiresAt:row.expiresAt,...(row.state==="CONFIRMED"?{result:json(row.resultJson)}:{})};}
function expect(t:Thread,expected:string|null){if(t.activeInterpretationId!==expected)fail(409,"STALE_DRAFT","Conversation changed; reload before retrying");}
async function supersede(db:PoolConnection,uid:number,old:Stored|null){if(old&&old.state!=="CONFIRMED")await db.execute("UPDATE nlp_interpretations SET supersededAt=UTC_TIMESTAMP(6) WHERE idInterpretation=? AND idPengguna=? AND supersededAt IS NULL",[old.idInterpretation,uid]);}
async function persist(db:PoolConnection,t:Thread,uid:number,old:Stored|null,draft:RevisedDraft,input:unknown,referenceAt?:string){
  const [counts]=await db.execute<(RowDataPacket&{total:number})[]>("SELECT COUNT(*) AS total FROM ai_conversation_messages WHERE idConversation=?",[t.idConversation]);
  if(Number(counts[0].total)+2>MAX_MESSAGES)fail(409,"CONVERSATION_LIMIT","Start a new conversation");
  if(draft.structuredDraft.idKegiatan!==null){const [groups]=await db.execute<RowDataPacket[]>("SELECT 1 FROM Kegiatan WHERE idKegiatan=? AND idPengguna=? FOR UPDATE",[draft.structuredDraft.idKegiatan,uid]);if(!groups.length)fail(422,"INVALID_GROUP","idKegiatan does not belong to current user");}
  const now=new Date(), expires=new Date(now.getTime()+15*60_000), id=randomUUID();
  const conflicts=draft.state==="READY"&&draft.structuredDraft.waktuMulai?await findConflictingActivities(uid,draft.structuredDraft.waktuMulai,db):[];
  const issues=[...draft.issues,...(conflicts.length?["Jadwal berpotensi bentrok; pilih waktu lain sebelum konfirmasi."]:[])];
  await supersede(db,uid,old);
  await db.execute(`INSERT INTO nlp_interpretations (idInterpretation,idPengguna,intent,state,structuredDraft,missingFields,issues,timeZone,referenceAt,expiresAt) VALUES (?,?,'CREATE_ACTIVITY',?,?,?,?,?,?,?)`,[id,uid,draft.state,JSON.stringify(draft.structuredDraft),JSON.stringify(draft.missingFields),JSON.stringify(issues),t.timeZone,sqlDate(referenceAt??now.toISOString()),sqlDate(expires.toISOString())]);
  const preview={id,intent:"CREATE_ACTIVITY",state:draft.state,structuredDraft:draft.structuredDraft,missingFields:draft.missingFields,issues,conflicts,referenceAt:referenceAt??now.toISOString(),timeZone:t.timeZone,expiresAt:expires.toISOString()};
  await db.execute("INSERT INTO ai_conversation_messages (idConversation,role,contentJson,createdAt) VALUES (?,'USER',?,UTC_TIMESTAMP(6)),(?,'ASSISTANT',?,UTC_TIMESTAMP(6))",[t.idConversation,JSON.stringify(input),t.idConversation,JSON.stringify(preview)]);
  await db.execute("UPDATE ai_conversations SET activeInterpretationId=?,updatedAt=UTC_TIMESTAMP(6) WHERE idConversation=? AND idPengguna=?",[id,t.idConversation,uid]);
  return {conversationId:t.idConversation,activeInterpretationId:id,preview};
}
export async function createConversation(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const p=parseConversationCreate(req.body);if(!p.ok)return fail(422,"INVALID_INPUT",p.message);
  const uid=owner(res),id=randomUUID();
  const data=await transaction(uid,async db=>{const [rows]=await db.execute<(RowDataPacket&{total:number})[]>("SELECT COUNT(*) AS total FROM ai_conversations WHERE idPengguna=?",[uid]);if(Number(rows[0].total)>=MAX_THREADS)fail(409,"CONVERSATION_LIMIT","Delete an unused conversation first");await db.execute("INSERT INTO ai_conversations (idConversation,idPengguna,title,timeZone,createdAt,updatedAt) VALUES (?,?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[id,uid,p.data.title,p.data.timeZone]);return thread(id,uid,db);});res.status(201).json({success:true,data});
});}
export async function listConversations(req:Request,res:Response):Promise<void>{await respond(res,async()=>{const p=parsePagination(req.query);if(!p.ok)return fail(422,"INVALID_INPUT",p.message);const {limit,offset}=p.data;const [rows]=await pool.execute<Thread[]>(`SELECT ${threadColumns} FROM ai_conversations WHERE idPengguna=? ORDER BY updatedAt DESC,idConversation LIMIT ? OFFSET ?`,[owner(res),limit,offset]);res.json({success:true,data:rows,pagination:{limit,offset,count:rows.length}});});}
export async function readConversation(req:Request,res:Response):Promise<void>{await respond(res,async()=>{const uid=owner(res),id=validId(req.params.id);const data=await transaction(uid,async db=>{const t=await thread(id,uid,db),active=await current(t,uid,db);const [rows]=await db.execute<RowDataPacket[]>("SELECT CAST(idMessage AS CHAR) AS idMessage,role,contentJson,DATE_FORMAT(createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt FROM ai_conversation_messages WHERE idConversation=? ORDER BY idMessage ASC LIMIT 100",[id]);return {...t,activeDraft:publicDraft(active),messages:rows.map(r=>({idMessage:r.idMessage,role:r.role,content:json(r.contentJson),createdAt:r.createdAt}))};});res.json({success:true,data});});}
export async function appendConversationMessage(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const uid=owner(res),id=validId(req.params.id),initial=await thread(id,uid),p=parseConversationMessage(req.body,initial.timeZone);
  if(!p.ok)return fail(422,"INVALID_INPUT",p.message);expect(initial,p.data.expectedInterpretationId);
  const before=await current(initial,uid);let parsed;
  try{parsed=await interpretIndonesianWithLLM(p.data.input.text,initial.timeZone);}catch(e){if(!(e instanceof NlpProviderError))throw e;}
  if(!parsed)return fail(422,"INTENT_UNSUPPORTED","Use a complete activity command or structured revision");
  const draft:RevisedDraft={...parsed,structuredDraft:{...parsed.structuredDraft,...(p.data.input.catatan===undefined?{}:{catatan:p.data.input.catatan})}};
  const data=await transaction(uid,async db=>{const t=await thread(id,uid,db);expect(t,p.data.expectedInterpretationId);const old=await current(t,uid,db);if(old?.state!==before?.state)fail(409,"STALE_DRAFT","Draft state changed; reload");return persist(db,t,uid,old,draft,{type:"COMMAND",text:p.data.input.text,...(p.data.input.catatan===undefined?{}:{catatan:p.data.input.catatan})},parsed.referenceAt);});res.status(201).json({success:true,data});
});}
export async function reviseConversation(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const uid=owner(res),id=validId(req.params.id),p=parseConversationRevision(req.body);if(!p.ok)return fail(422,"INVALID_INPUT",p.message);
  const data=await transaction(uid,async db=>{const t=await thread(id,uid,db);expect(t,p.data.expectedInterpretationId);const old=await current(t,uid,db);if(!old||old.state==="CONFIRMED"||old.supersededAt||Date.parse(old.expiresAt)<=Date.now())return fail(409,"DRAFT_NOT_EDITABLE","Start a new command");let draft;try{draft=reviseDraft(json<ConversationDraft>(old.structuredDraft),json<string[]>(old.missingFields),p.data.overrides);}catch(e){return fail(422,"INVALID_REVISION",e instanceof Error?e.message:"Invalid revision");}return persist(db,t,uid,old,draft,{type:"REVISION",overrides:p.data.overrides});});res.status(201).json({success:true,data});
});}
export async function deleteConversation(req:Request,res:Response):Promise<void>{await respond(res,async()=>{const uid=owner(res),id=validId(req.params.id);await transaction(uid,async db=>{const t=await thread(id,uid,db);await supersede(db,uid,await current(t,uid,db));await db.execute("DELETE FROM ai_conversations WHERE idConversation=? AND idPengguna=?",[id,uid]);});res.status(204).end();});}
export async function handleConversationTurn(req:Request,res:Response):Promise<void>{await respond(res,async()=>{
  const p=parseConversationTurnRequest(req.body);if(!p.ok)return fail(422,"INVALID_INPUT",p.message);
  const uid=owner(res);
  const deps:TurnRuntimeDeps={
    withTransaction:async(fn)=>transaction(uid,fn),
    lockScheduleOwner:async(conn,userId)=>{const ok=await lockScheduleOwner(conn,userId);if(!ok)fail(401,"INVALID_ACCOUNT","Invalid account");},
    callBoundedTurnLlm:async({timeZone,referenceNowIso,recentMessages,activeDraft,userText,attachmentSummaries})=>{
      const combinedText=attachmentSummaries.length
        ? `${userText}\n\nLampiran:\n${attachmentSummaries.join("\n")}`
        :userText;
      for(let attempt=0;attempt<2;attempt++){
        try{
          const turnEnvelope=await interpretConversationTurnWithLLM({
            userText:combinedText,
            timeZone,
            referenceNowIso,
            recentMessages,
            activeDraft,
          });
          if(turnEnvelope)return turnEnvelope;
          break;
        }catch(e){
          if(e instanceof NlpProviderError){
            if(attempt===0){await new Promise((r)=>setTimeout(r,300));continue;}
            return fail(503,"NLP_UNAVAILABLE","AI parser service is temporarily unavailable");
          }
          throw e;
        }
      }
      const interpreted=await interpretIndonesianWithLLM(userText,timeZone,new Date(referenceNowIso));
      if(!interpreted)return {reply:"Pesan diterima. Silakan perjelas jadwal atau aktivitas yang ingin dibuat atau diubah.",intent:"chat",draftPatch:null,newDraft:null};
      const isRevision=Boolean(activeDraft&&activeDraft.state!=="CONFIRMED");
      return {
        reply:interpreted.state==="READY"?`Draft jadwal "${interpreted.structuredDraft.namaAktivitas}" siap dikonfirmasi.`:`Mohon lengkapi detail berikut: ${interpreted.missingFields.join(", ")}.`,
        intent:isRevision?"revise":"create",
        draftPatch:isRevision?{namaAktivitas:interpreted.structuredDraft.namaAktivitas,waktuMulai:interpreted.structuredDraft.waktuMulai,reminderTriggerAt:interpreted.structuredDraft.reminderTriggerAt,idKegiatan:interpreted.structuredDraft.idKegiatan,catatan:interpreted.structuredDraft.catatan}:null,
        newDraft:isRevision?null:interpreted.structuredDraft,
      };
    },
    listBusyActivities:async(conn,userId)=>{
      const [rows]=await conn.execute<RowDataPacket[]>("SELECT idAktivitas,namaAktivitas,DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%s.%fZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%s.%fZ') AS waktuSelesai,status FROM Aktivitas WHERE idPengguna=?",[userId]);
      return rows.map(r=>({idAktivitas:Number(r.idAktivitas),namaAktivitas:String(r.namaAktivitas),waktuMulai:String(r.waktuMulai),waktuSelesai:r.waktuSelesai?String(r.waktuSelesai):null,status:String(r.status)})) as BusyActivity[];
    },
    persistConfirmedActivity:async(conn,{idPengguna,draft,allowOverlap})=>{
      if(!draft.waktuMulai)return fail(422,"MISSING_START_TIME","waktuMulai is required to save activity");
      if(draft.idKegiatan!==null){const [groups]=await conn.execute<RowDataPacket[]>("SELECT 1 FROM Kegiatan WHERE idKegiatan=? AND idPengguna=? FOR UPDATE",[draft.idKegiatan,idPengguna]);if(!groups.length)return fail(422,"INVALID_GROUP","idKegiatan does not belong to current user");}
      if(!allowOverlap){const conflicts=await findConflictingActivities(idPengguna,draft.waktuMulai,conn);if(conflicts.length>0)return fail(409,"SCHEDULE_CONFLICT","Schedule conflicts with an existing activity");}
      const [result]=await conn.execute<any>("INSERT INTO Aktivitas (idPengguna,idKegiatan,namaAktivitas,waktuMulai,catatan,status) VALUES (?,?,?,?,?,'PENDING')",[idPengguna,draft.idKegiatan,draft.namaAktivitas,sqlDate(draft.waktuMulai),draft.catatan??null]);
      return {idAktivitas:Number(result.insertId),namaAktivitas:draft.namaAktivitas,waktuMulai:draft.waktuMulai};
    },
  };
  const data=await executeConversationTurn(deps,uid,p.data);
  res.status(p.data.action==="confirm"?200:201).json({success:true,data});
});}

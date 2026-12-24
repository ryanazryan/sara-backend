import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import pool from "../config/database.js";
import { lockScheduleOwner } from "./schedule-consistency.service.js";
import { historyCursor, attributeHistory } from "./history-actor.service.js";
import { busyEndSql, busyStatusSql } from "./schedule-conflict.service.js";
import { pointConflicts, type BusyActivity } from "./conversation-draft.service.js";
import { internalConflicts } from "./nlp-batch-confirm.service.js";
import { MAX_V2_ATTACHMENT_TEXT_LENGTH, type AttachmentReview, type ConversationLocale, type ParsedConversationTurnRequest } from "../validators/conversation-turn.validators.js";
import { buildRecentContext, pendingAttachmentIds, referencesCurrentDraft, MAX_RECENT_MESSAGES, type HistoryEntry } from "./conversation-v2-context.service.js";
import { applyModel, fail, hash, isAcknowledgement, json, previewItems, selectItems, sqlDate, type Item, type ModelTurn } from "./conversation-v2-domain.service.js";
import { callConversationModel, type ModelContext } from "./conversation-v2-model.service.js";

type Thread=RowDataPacket & {idConversation:string;title:string;timeZone:string;turnRevision:number;createdAt:string;updatedAt:string};
type Draft=RowDataPacket & {idDraft:string;draftVersion:number;itemsJson:unknown;expiresAt:string;confirmedHash:string|null;savedJson:unknown};
type Turn=ParsedConversationTurnRequest;
type Message=Extract<Turn,{action:"message"}>;
type Confirmation=Extract<Turn,{action:"confirm"}>;
const threadCols="idConversation,title,timeZone,turnRevision,DATE_FORMAT(createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(updatedAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt";
const draftCols="idDraft,draftVersion,itemsJson,DATE_FORMAT(expiresAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,confirmedHash,savedJson";
const activityCols="idAktivitas,idKegiatan,namaAktivitas,DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,kategori,prioritas,lokasi,catatan,status";
const MAX_THREADS=100, MAX_MESSAGES=100, TTL=15*60_000;
const isActive=(d:Draft|null):d is Draft=>!!d&&!d.confirmedHash&&Date.parse(d.expiresAt)>Date.now();
export async function ownerTransaction<T>(uid:number,fn:(db:PoolConnection)=>Promise<T>):Promise<T>{
  const db=await pool.getConnection();try{await db.beginTransaction();if(!await lockScheduleOwner(db,uid))fail(401,"INVALID_ACCOUNT","Invalid account");const result=await fn(db);await db.commit();return result;}catch(e){await db.rollback();throw e;}finally{db.release();}
}
async function owned(db:PoolConnection,uid:number,id:string):Promise<Thread>{const [rows]=await db.execute<Thread[]>(`SELECT ${threadCols} FROM ai_conversations WHERE idConversation=? AND idPengguna=? AND apiVersion=2 FOR UPDATE`,[id,uid]);return rows[0]??fail(404,"CONVERSATION_NOT_FOUND","V2 conversation not found");}
async function latest(db:PoolConnection,id:string):Promise<Draft|null>{const [rows]=await db.execute<Draft[]>(`SELECT ${draftCols} FROM ai_conversation_v2_drafts WHERE idConversation=? ORDER BY draftVersion DESC LIMIT 1 FOR UPDATE`,[id]);return rows[0]??null;}
async function replay(db:PoolConnection,uid:number,turn:Turn){const [rows]=await db.execute<RowDataPacket[]>("SELECT requestHash,responseJson FROM ai_conversation_turns WHERE idPengguna=? AND clientTurnId=?",[uid,turn.clientTurnId]);if(!rows[0])return null;if(rows[0].requestHash!==hash(turn))fail(409,"TURN_CONFLICT","clientTurnId already used with a different payload");return {...json<Record<string,unknown>>(rows[0].responseJson),replayed:true};}
async function saveTurn(db:PoolConnection,uid:number,id:string,turn:Turn,result:Record<string,unknown>){const turnId=result.turnId;if(typeof turnId!=="string"||!turnId)throw new Error("Invalid conversation turn ID");await db.execute("INSERT INTO ai_conversation_turns (idTurn,idPengguna,idConversation,clientTurnId,action,requestHash,responseJson,createdAt) VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(6))",[turnId,uid,id,turn.clientTurnId,turn.action,hash(turn),JSON.stringify(result)]);return result;}
async function countMessages(db:PoolConnection,id:string,needed:number){const [rows]=await db.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM ai_conversation_messages WHERE idConversation=?",[id]);if(Number(rows[0].n)+needed>MAX_MESSAGES)fail(409,"CONVERSATION_LIMIT","Start a new conversation");}
async function bump(db:PoolConnection,uid:number,id:string){await db.execute("UPDATE ai_conversations SET turnRevision=turnRevision+1,updatedAt=UTC_TIMESTAMP(6) WHERE idConversation=? AND idPengguna=? AND apiVersion=2",[id,uid]);}
async function busy(db:PoolConnection,uid:number,items:Item[]):Promise<BusyActivity[]>{
  const starts=items.flatMap(i=>i.structuredDraft.waktuMulai?[Date.parse(i.structuredDraft.waktuMulai)]:[]);if(!starts.length)return [];
  const end=new Date(Math.max(...starts)+48*3600000+15*60000);if(end.getUTCFullYear()>9999)fail(422,"INVALID_DATE_RANGE","Choose a supported date range");
  const from=sqlDate(new Date(Math.min(...starts)).toISOString()),to=sqlDate(end.toISOString());
  const [rows]=await db.execute<(RowDataPacket&BusyActivity)[]>(`SELECT idAktivitas,namaAktivitas,DATE_FORMAT(waktuMulai,'%Y-%m-%dT%H:%i:%sZ') AS waktuMulai,DATE_FORMAT(waktuSelesai,'%Y-%m-%dT%H:%i:%sZ') AS waktuSelesai,status FROM Aktivitas WHERE idPengguna=? AND ${busyStatusSql} AND waktuMulai IS NOT NULL AND waktuMulai<? AND (${busyEndSql})>? ORDER BY waktuMulai,idAktivitas LIMIT 1001`,[uid,to,from]);
  if(rows.length>1000)fail(409,"SCHEDULE_TOO_DENSE","Choose a narrower schedule range");return rows;
}
async function checkGroups(db:PoolConnection,uid:number,items:Item[]){for(const i of items){const group=i.structuredDraft.idKegiatan;if(group!==null){const [rows]=await db.execute<RowDataPacket[]>("SELECT 1 FROM Kegiatan WHERE idKegiatan=? AND idPengguna=? FOR UPDATE",[group,uid]);if(!rows.length)fail(422,"INVALID_GROUP","idKegiatan does not belong to current user");}}}
async function view(db:PoolConnection,uid:number,d:Draft|null){
  if(!d)return {draft:null,items:[]};const source=json<Item[]>(d.itemsJson);const active=isActive(d);const list=active?previewItems(source,await busy(db,uid,source),Date.now()):source.map(i=>({...i,conflicts:[],options:[],conflictingItemIds:[]}));
  const version=Number(d.draftVersion),state=d.confirmedHash?"CONFIRMED":!active?"EXPIRED":source.every(i=>i.state==="READY")?"READY":"NEEDS_CLARIFICATION";
  const meta={id:d.idDraft,version,state,expiresAt:d.expiresAt};
  return {draft:source.length===1?{...list[0],...meta}:{...meta,structuredDraft:null,missingFields:[],issues:[],conflicts:[],options:[]},items:source.length>1?list:[]};
}
type ResolvedAttachment = { id: string; sourceType: string; text: string; originalText: string; expiresAt: string };
async function attachments(db:PoolConnection,uid:number,ids:string[]|undefined,reviews:AttachmentReview[] = [],allowMissing = false):Promise<{list:ResolvedAttachment[];unavailable:boolean}> {
  const list:ResolvedAttachment[]=[];
  let total=0,unavailable=false;
  const edited = new Map(reviews.map(review => [review.attachmentId, review.extractedText]));
  for(const id of ids??[]) {
    const [rows]=await db.execute<RowDataPacket[]>("SELECT sourceType,extractedText,DATE_FORMAT(expiresAt,'%Y-%m-%d %H:%i:%s.%f') AS expiresAt FROM ai_conversation_v2_attachments WHERE idAttachment=? AND idPengguna=? AND expiresAt>UTC_TIMESTAMP(6)",[id,uid]);
    if(!rows[0]) {
      if (allowMissing) {unavailable=true;continue;}
      fail(404,"ATTACHMENT_NOT_FOUND","Attachment not found or expired");
    }
    const originalText=String(rows[0].extractedText),text=edited.get(id)??originalText;
    total+=text.length;
    if(total>MAX_V2_ATTACHMENT_TEXT_LENGTH)fail(422,"ATTACHMENT_TEXT_TOO_LONG","Combined attachment text exceeds 4096 characters");
    list.push({id,sourceType:String(rows[0].sourceType),text,originalText,expiresAt:String(rows[0].expiresAt)});
  }
  // Do not supply a partial set of prior attachments: the model should ask for a fresh upload instead.
  return {list:unavailable ? [] : list,unavailable};
}
async function history(db:PoolConnection,id:string):Promise<HistoryEntry[]> {
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT role,contentJson FROM ai_conversation_messages WHERE idConversation=? ORDER BY idMessage DESC LIMIT ${MAX_RECENT_MESSAGES}`,[id]);
  return rows.map(r=>({role:String(r.role),content:json<Record<string,unknown>>(r.contentJson)}));
}
// The reviewed copy is immutable and expires with its original. No raw or edited text is copied into conversation history.
async function persistReviewedAttachments(db:PoolConnection,uid:number,items:ResolvedAttachment[]):Promise<string[]> {
  const changed=items.filter(a=>a.text!==a.originalText).length;
  if(changed) {
    const [rows]=await db.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM ai_conversation_v2_attachments WHERE idPengguna=? AND expiresAt>UTC_TIMESTAMP(6)",[uid]);
    if(Number(rows[0].n)+changed>30)fail(409,"ATTACHMENT_LIMIT","Wait for existing attachments to expire");
  }
  const ids:string[]=[];
  for(const a of items) {
    if(a.text===a.originalText) {ids.push(a.id);continue;}
    const id=randomUUID();
    await db.execute("INSERT INTO ai_conversation_v2_attachments (idAttachment,idPengguna,sourceType,extractedText,expiresAt,createdAt) VALUES (?,?,?,?,?,UTC_TIMESTAMP(6))",[id,uid,a.sourceType,a.text,a.expiresAt]);
    ids.push(id);
  }
  return ids;
}
const localized = (locale: ConversationLocale | undefined, id: string, en: string) => locale === "en-EN" ? en : id;
function resultBase(id:string,reply:string,status:string,v:Awaited<ReturnType<typeof view>>,saved:unknown[]=[],replayed=false){return {conversationId:id,turnId:randomUUID(),reply,status,...v,saved,replayed,serverTime:new Date().toISOString()};}

async function message(uid:number,turn:Message,model:(ctx:ModelContext)=>Promise<ModelTurn>){
  // Phase A: short consistent read. No network calls while a connection or owner lock is held.
  const snap=await ownerTransaction(uid,async db=>{
    const prior=await replay(db,uid,turn);if(prior)return {prior} as const;
    const t=turn.conversationId?await owned(db,uid,turn.conversationId):null;
    if(t&&turn.timeZone&&turn.timeZone!==t.timeZone)fail(409,"TIMEZONE_CHANGED","Start a new conversation to change timezone");
    const draft=t?await latest(db,t.idConversation):null;
    if(t)await countMessages(db,t.idConversation,2);
    const entries=t?await history(db,t.idConversation):[];
    const explicit=!!turn.attachmentIds?.length;
    // An explicitly reviewed attachment starts a new planning scope, not a
    // revision of an unrelated draft. A null draftVersion stays null on follow-ups.
    const currentDraft=!!draft&&referencesCurrentDraft(entries[0],Number(draft.draftVersion));
    const active=!explicit&&currentDraft&&isActive(draft)?json<Item[]>(draft.itemsJson):[];
    const attachmentIds=explicit?turn.attachmentIds!:pendingAttachmentIds(entries);
    const resolved=await attachments(db,uid,attachmentIds,turn.attachmentReviews,!explicit);
    const context:ModelContext={locale:turn.locale,text:turn.text??"",timeZone:t?.timeZone??turn.timeZone??"Asia/Jakarta",referenceAt:new Date().toISOString(),recent:buildRecentContext(entries),active,attachments:resolved.list.map(({sourceType,text})=>({sourceType,text})),attachmentContextUnavailable:resolved.unavailable};
    const lastStatus=entries[0]?.role==="ASSISTANT"?entries[0].content.status:undefined;
    return {prior:null,t,draft,currentDraft,context,explicit,attachmentIds:resolved.list.map(a=>a.id),lastStatus,attachmentContextIds:attachmentIds} as const;
  });
  if(snap.prior)return snap.prior;
  const {t,draft,currentDraft,context,explicit,attachmentIds,lastStatus,attachmentContextIds}=snap;
  if(!context)throw new Error("Missing snapshot");
  // Acknowledgement is local only when a complete reviewed draft is already awaiting confirmation.
  const ack=!!context.active.length&&context.active.every(i=>i.state==="READY")&&!context.attachments.length&&!context.attachmentContextUnavailable&&(lastStatus==="draft_ready"||lastStatus==="awaiting_confirmation")&&isAcknowledgement(context.text);
  const m=ack?null:await model(context);
  const proposed=m?applyModel(m,context.active,Date.now()):null;
  // Phase B: re-acquire owner lock, check the snapshot and all invariants again, then commit.
  return ownerTransaction(uid,async db=>{
    const prior=await replay(db,uid,turn);if(prior)return prior;
    let id:string;let live:Draft|null=null;
    if(t){id=t.idConversation;const current=await owned(db,uid,id);if(Number(current.turnRevision)!==Number(t.turnRevision))fail(409,"STALE_TURN","Conversation changed; reload and retry with a new turn ID");live=await latest(db,id);if((draft?.idDraft??null)!==(live?.idDraft??null))fail(409,"STALE_DRAFT","Draft changed");if(context.active.length&&(ack||m?.draftPatch!=null)&&!isActive(live))fail(409,"DRAFT_EXPIRED","Draft expired during this turn");await countMessages(db,id,2);}
    else{const [rows]=await db.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM ai_conversations WHERE idPengguna=?",[uid]);if(Number(rows[0].n)>=MAX_THREADS)fail(409,"CONVERSATION_LIMIT","Delete an unused conversation first");id=randomUUID();await db.execute("INSERT INTO ai_conversations (idConversation,idPengguna,title,timeZone,apiVersion,turnRevision,createdAt,updatedAt) VALUES (?,?,?,?,2,0,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[id,uid,(turn.text??localized(turn.locale,"Lampiran jadwal","Schedule attachment")).slice(0,100),context.timeZone]);}
    // Recheck attachment ownership/expiry after the provider call. No raw binary is retained.
    const resolvedAgain=await attachments(db,uid,attachmentIds,turn.attachmentReviews);
    const usedIds=explicit?await persistReviewedAttachments(db,uid,resolvedAgain.list):attachmentIds;
    if(proposed){await checkGroups(db,uid,proposed);const draftId=randomUUID(),version=Number(live?.draftVersion??0)+1;const expiry=new Date(Date.now()+TTL).toISOString();await db.execute("INSERT INTO ai_conversation_v2_drafts (idDraft,idConversation,draftVersion,itemsJson,expiresAt,createdAt) VALUES (?,?,?,?,?,UTC_TIMESTAMP(6))",[draftId,id,version,JSON.stringify(proposed),sqlDate(expiry)]);live=await latest(db,id);}
    // Only supersede after a successful provider result and inside the same
    // owner transaction; failed inference must not discard a valid old draft.
    if(explicit&&!proposed&&isActive(live)){
      await db.execute("UPDATE ai_conversation_v2_drafts SET expiresAt=UTC_TIMESTAMP(6) WHERE idDraft=? AND confirmedHash IS NULL",[live.idDraft]);
    }
    const visible=proposed||(!explicit&&currentDraft&&isActive(live))?live:null;
    const v=await view(db,uid,visible);
    const ready=isActive(visible)&&json<Item[]>(visible.itemsJson).every(i=>i.state==="READY");
    let status:string,reply:string;
    if(ack){status=ready?"awaiting_confirmation":"needs_clarification";reply=ready?localized(turn.locale,"Tinjau jadwal ini, lalu tekan konfirmasi untuk menyimpan.","Review the schedule, then confirm to save it."):localized(turn.locale,"Lengkapi detail jadwal yang masih kurang sebelum menyimpan.","Complete the missing schedule details before saving.");}
    else if(proposed){status=ready?"draft_ready":"needs_clarification";reply=ready?localized(turn.locale,"Draft sudah disiapkan. Tinjau jadwal sebelum menyimpan.","Your draft is ready. Review the schedule before saving."):m!.reply;}
    else{status=m?.intent==="unsupported"?"unsupported":m?.intent==="clarify"||m?.intent==="revise"?"needs_clarification":"informational";reply=m?.reply??localized(turn.locale,"Silakan jelaskan rencanamu.","Tell me about your plans.");}
    const out=resultBase(id,reply,status,v);
    await db.execute("INSERT INTO ai_conversation_messages (idConversation,role,contentJson,createdAt) VALUES (?,'USER',?,UTC_TIMESTAMP(6)),(?,'ASSISTANT',?,UTC_TIMESTAMP(6))",[id,JSON.stringify({text:turn.text??"[Lampiran]",attachmentIds:explicit?usedIds:[],sourceTypes:explicit?context.attachments.map(a=>a.sourceType):[],...(!explicit&&attachmentContextIds.length?{contextAttachmentIds:attachmentContextIds}:{})}),id,JSON.stringify({reply,status,draftVersion:visible?Number(visible.draftVersion):null})]);
    await bump(db,uid,id);return saveTurn(db,uid,id,turn,out);
  });
}
async function confirm(uid:number,turn:Confirmation,res:Response){return ownerTransaction(uid,async db=>{
  const prior=await replay(db,uid,turn);if(prior)return prior;
  const t=await owned(db,uid,turn.conversationId),d=await latest(db,t.idConversation);
  if(!d||Number(d.draftVersion)!==turn.confirmation.draftVersion)fail(409,"STALE_DRAFT","Draft version is stale");
  const original=json<Item[]>(d.itemsJson);const selection=turn.confirmation.itemIds??(original.length===1?[original[0].itemId]:[]);
  const confHash=hash({version:turn.confirmation.draftVersion,itemIds:[...selection].sort(),overrides:turn.confirmation.overrides??{},allowOverlap:false});
  if(d.confirmedHash){if(d.confirmedHash!==confHash)fail(409,"CONFIRM_PAYLOAD_CONFLICT","Draft already confirmed with another selection or overrides");const saved=json<unknown[]>(d.savedJson);return saveTurn(db,uid,t.idConversation,turn,resultBase(t.idConversation,localized(turn.locale,"Jadwal sudah tersimpan.","The schedule is already saved."),"saved",await view(db,uid,d),saved,true));}
  if(!isActive(d))fail(409,"DRAFT_EXPIRED","Draft expired; create a new draft");
  if(turn.confirmation.allowOverlap)fail(422,"OVERLAP_DISABLED","Conflict overrides are not enabled");
  const items=selectItems(original,turn.confirmation.itemIds,turn.confirmation.overrides,Date.now());
  await checkGroups(db,uid,items);const rows=await busy(db,uid,items);
  for(const i of items){if(pointConflicts(rows,Date.parse(i.structuredDraft.waktuMulai!)).length)fail(409,"SCHEDULE_CONFLICT","Selected activity conflicts with the current schedule");}
  // Do not block a valid confirmation because the history display limit has been reached.
  const saved:unknown[]=[];
  for(const i of items){const a=i.structuredDraft,now=Date.now();if(Date.parse(d.expiresAt)<=now||Date.parse(a.waktuMulai!)<=now||(a.reminderTriggerAt&&Date.parse(a.reminderTriggerAt)<=now))fail(409,"DRAFT_EXPIRED","Draft or reminder time expired");
    const cursor=await historyCursor(db,uid);
    const [inserted]=await db.execute<ResultSetHeader>("INSERT INTO Aktivitas (idPengguna,idKegiatan,namaAktivitas,waktuMulai,catatan,status) VALUES (?,?,?,?,?,'TO DO')",[uid,a.idKegiatan,a.namaAktivitas,sqlDate(a.waktuMulai!),a.catatan??null]);
    await attributeHistory(db,res,cursor,inserted.insertId,"CREATED","NLP_CONFIRM",d.idDraft);
    let reminder:null|{idReminder:number;idAktivitas:number;triggerAt:string;status:string}=null;
    if(a.reminderTriggerAt){const [r]=await db.execute<ResultSetHeader>("INSERT INTO activity_reminders (idAktivitas,triggerAt,expiresAt,status,createdAt,updatedAt) VALUES (?,?,NULL,'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[inserted.insertId,sqlDate(a.reminderTriggerAt)]);reminder={idReminder:r.insertId,idAktivitas:inserted.insertId,triggerAt:a.reminderTriggerAt,status:"PENDING"};}
    const [activity]=await db.execute<RowDataPacket[]>(`SELECT ${activityCols} FROM Aktivitas WHERE idAktivitas=? AND idPengguna=?`,[inserted.insertId,uid]);if(!activity[0])throw new Error("Created activity missing");saved.push({itemId:i.itemId,activity:activity[0],reminder});
  }
  const [updated]=await db.execute<ResultSetHeader>("UPDATE ai_conversation_v2_drafts SET confirmedHash=?,savedJson=? WHERE idDraft=? AND confirmedHash IS NULL",[confHash,JSON.stringify(saved),d.idDraft]);if(updated.affectedRows!==1)throw new Error("Draft confirmation changed unexpectedly");
  await bump(db,uid,t.idConversation);const confirmed=await latest(db,t.idConversation);const out=resultBase(t.idConversation,localized(turn.locale,"Jadwal berhasil disimpan.","The schedule was saved successfully."),"saved",await view(db,uid,confirmed),saved);
  await db.execute("INSERT INTO ai_conversation_messages (idConversation,role,contentJson,createdAt) VALUES (?,'ASSISTANT',?,UTC_TIMESTAMP(6))",[t.idConversation,JSON.stringify({reply:out.reply,status:out.status,draftVersion:d.draftVersion,saved})]);
  return saveTurn(db,uid,t.idConversation,turn,out);
});}
export async function executeV2Turn(uid:number,turn:Turn,res:Response,model=callConversationModel){return turn.action==="confirm"?confirm(uid,turn,res):message(uid,turn,model);}
// List projections are owner-scoped and use the same occupancy rule as confirmation.
type ListStatus = "saved"|"conflict"|"needs_clarification"|"draft_ready"|"awaiting_confirmation"|"expired"|"informational"|"unsupported";
type ListSource = "TEXT"|"IMAGE"|"DOCUMENT"|"VOICE"|"MIXED"|"ATTACHMENT";
type ListRow = Thread & {messageCount:number|string; lastRole:"USER"|"ASSISTANT"|null; lastContent:unknown; lastAt:string|null; mediaContent:unknown};
const listMediaTypes = new Set<string>(["IMAGE","DOCUMENT","VOICE"]);
function listContent(raw:unknown):Record<string,unknown> {
  return raw==null?{}:json<Record<string,unknown>>(raw);
}
function listAttachmentIds(content:Record<string,unknown>):string[] {
  return Array.isArray(content.attachmentIds)?content.attachmentIds.filter((x):x is string=>typeof x==="string").slice(0,10):[];
}
function listPreview(role:ListRow["lastRole"],content:Record<string,unknown>,createdAt:string|null) {
  if(!role||!createdAt)return null;
  // Do not expose an attachment's extraction or embedded saved objects in a list.
  const raw=role==="USER"?(listAttachmentIds(content).length?"[Lampiran]":content.text):content.reply;
  const normalized=typeof raw==="string"?raw.replace(/\s+/gu," ").trim():"";
  const chars=Array.from(normalized);
  return {role,text:chars.length>160?chars.slice(0,159).join("")+"…":normalized,createdAt};
}
function listStoredTypes(content:Record<string,unknown>):unknown[]|null {
  const ids=listAttachmentIds(content),types=content.sourceTypes;
  return Array.isArray(types)&&types.length===ids.length&&types.every(x=>typeof x==="string"&&listMediaTypes.has(x))?types:null;
}
function listSource(content:Record<string,unknown>,sources:Map<string,string>):ListSource {
  const ids=listAttachmentIds(content);if(!ids.length)return "TEXT";
  const types=listStoredTypes(content)??ids.map(id=>sources.get(id));
  if(types.some(x=>typeof x!=="string"||!listMediaTypes.has(x)))return "ATTACHMENT";
  const distinct=[...new Set(types)];return distinct.length>1?"MIXED":distinct[0] as ListSource;
}
async function listLegacySources(db:PoolConnection,uid:number,contents:Record<string,unknown>[]) {
  const ids=[...new Set(contents.flatMap(c=>listStoredTypes(c)===null?listAttachmentIds(c):[]))];
  const sources=new Map<string,string>();if(!ids.length)return sources;
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT idAttachment,sourceType FROM ai_conversation_v2_attachments WHERE idPengguna=? AND expiresAt>UTC_TIMESTAMP(6) AND idAttachment IN (${ids.map(()=>"?").join(",")})`,[uid,...ids]);
  for(const row of rows)sources.set(String(row.idAttachment),String(row.sourceType));return sources;
}
async function listLatestDrafts(db:PoolConnection,ids:string[]) {
  const drafts=new Map<string,Draft>();if(!ids.length)return drafts;
  // IDs come exclusively from the owned V2 page above, within the same transaction.
  const [rows]=await db.execute<(Draft&{idConversation:string})[]>(`SELECT d.idConversation,${draftCols} FROM ai_conversation_v2_drafts d WHERE d.idConversation IN (${ids.map(()=>"?").join(",")}) AND d.draftVersion=(SELECT MAX(v.draftVersion) FROM ai_conversation_v2_drafts v WHERE v.idConversation=d.idConversation)`,ids);
  for(const row of rows)drafts.set(row.idConversation,row);return drafts;
}
async function listBusyStarts(db:PoolConnection,uid:number,items:Item[]) {
  const starts=[...new Set(items.flatMap(i=>i.structuredDraft.waktuMulai?[sqlDate(i.structuredDraft.waktuMulai)]:[]))];
  if(!starts.length)return new Set<string>();
  // One bounded parameterized query for the page, not a query per draft item.
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT p.startAt FROM JSON_TABLE(?, '$[*]' COLUMNS (startAt VARCHAR(19) PATH '$')) AS p WHERE EXISTS (SELECT 1 FROM Aktivitas WHERE idPengguna=? AND ${busyStatusSql} AND waktuMulai IS NOT NULL AND waktuMulai<DATE_ADD(CAST(p.startAt AS DATETIME), INTERVAL 15 MINUTE) AND (${busyEndSql})>CAST(p.startAt AS DATETIME))`,[JSON.stringify(starts),uid]);
  return new Set<string>(rows.map(r=>String(r.startAt)));
}
function listHasConflicts(items:Item[],busyStarts:Set<string>):boolean {
  return Object.values(internalConflicts(items)).some(ids=>ids.length>0)||items.some(i=>!!i.structuredDraft.waktuMulai&&busyStarts.has(sqlDate(i.structuredDraft.waktuMulai)));
}
export async function listV2(uid:number,limit:number,offset:number,q="") {
  // Shared owner lock provides a coherent snapshot of thread, draft and schedule.
  // Account quota is 100 threads; only the requested page receives conflict checks.
  return ownerTransaction(uid,async db=>{
    const [rows]=await db.execute<ListRow[]>(`SELECT t.idConversation,t.title,t.timeZone,t.turnRevision,
      DATE_FORMAT(t.createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(t.updatedAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt,
      (SELECT COUNT(*) FROM ai_conversation_messages c WHERE c.idConversation=t.idConversation) AS messageCount,
      m.role AS lastRole,m.contentJson AS lastContent,DATE_FORMAT(m.createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS lastAt,
      (SELECT a.contentJson FROM ai_conversation_messages a WHERE a.idConversation=t.idConversation AND a.role='USER' AND COALESCE(JSON_LENGTH(JSON_EXTRACT(a.contentJson,'$.attachmentIds')),0)>0 ORDER BY a.idMessage DESC LIMIT 1) AS mediaContent
      FROM ai_conversations t LEFT JOIN ai_conversation_messages m ON m.idMessage=(SELECT l.idMessage FROM ai_conversation_messages l WHERE l.idConversation=t.idConversation ORDER BY l.idMessage DESC LIMIT 1)
      WHERE t.idPengguna=? AND t.apiVersion=2 ORDER BY t.updatedAt DESC,t.idConversation ASC`,[uid]);
    const normalize=(s:string)=>s.normalize("NFKC").toLocaleLowerCase("id-ID");const needle=normalize(q);
    const matched=rows.map(row=>({row,content:listContent(row.lastContent),lastMessage:listPreview(row.lastRole,listContent(row.lastContent),row.lastAt)}))
      .filter(x=>!needle||normalize(x.row.title).includes(needle)||normalize(x.lastMessage?.text??"").includes(needle));
    const page=matched.slice(offset,offset+limit);
    const drafts=await listLatestDrafts(db,page.map(x=>x.row.idConversation));
    const prepared=page.map(x=>{const candidate=drafts.get(x.row.idConversation)??null;const d=candidate&&referencesCurrentDraft({role:x.row.lastRole??"",content:x.content},Number(candidate.draftVersion))?candidate:null,active=isActive(d);return {...x,d,active,items:active?json<Item[]>(d.itemsJson):[]};});
    const busyStarts=await listBusyStarts(db,uid,prepared.flatMap(x=>x.items));
    const sources=await listLegacySources(db,uid,page.map(x=>listContent(x.row.mediaContent)));
    const data=[];
    for(const {row,content,lastMessage,d,active,items} of prepared) {
      const hasConflicts=active&&listHasConflicts(items,busyStarts);
      const status:ListStatus=d?.confirmedHash?"saved":d&&!active?"expired":hasConflicts?"conflict":active&&items.some(i=>i.state!=="READY")?"needs_clarification":active?(content.status==="awaiting_confirmation"?"awaiting_confirmation":"draft_ready"):content.status==="unsupported"?"unsupported":content.status==="needs_clarification"?"needs_clarification":"informational";
      data.push({idConversation:row.idConversation,title:row.title,timeZone:row.timeZone,turnRevision:Number(row.turnRevision),createdAt:row.createdAt,updatedAt:row.updatedAt,lastMessage,messageCount:Number(row.messageCount),draftCount:items.length,status,hasConflicts,sourceType:listSource(listContent(row.mediaContent),sources)});
    }
    const total=matched.length,hasMore=offset+data.length<total;
    return {data,pagination:{limit,offset,count:data.length,total,hasMore,nextOffset:hasMore?offset+data.length:null}};
  });
}

export async function readV2(uid:number,id:string){return ownerTransaction(uid,async db=>{const t=await owned(db,uid,id),candidate=await latest(db,id);const [rows]=await db.execute<RowDataPacket[]>("SELECT CAST(idMessage AS CHAR) AS idMessage,role,contentJson,DATE_FORMAT(createdAt,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt FROM ai_conversation_messages WHERE idConversation=? ORDER BY idMessage ASC LIMIT 101",[id]);const last=rows.at(-1);const d=candidate&&referencesCurrentDraft(last?{role:String(last.role),content:json<Record<string,unknown>>(last.contentJson)}:undefined,Number(candidate.draftVersion))?candidate:null;return {...t,...await view(db,uid,d),saved:d?.confirmedHash?json(d.savedJson):[],messages:rows.map(r=>({idMessage:r.idMessage,role:r.role,content:json(r.contentJson),createdAt:r.createdAt}))};});}
export async function deleteV2(uid:number,id:string){await ownerTransaction(uid,async db=>{await owned(db,uid,id);await db.execute("DELETE FROM ai_conversations WHERE idConversation=? AND idPengguna=? AND apiVersion=2",[id,uid]);});}
export async function storeAttachment(uid:number,sourceType:string,text:string){if(!text.trim()||text.length>MAX_V2_ATTACHMENT_TEXT_LENGTH)fail(422,"INVALID_ATTACHMENT_TEXT","Attachment text must contain 1-4096 characters");return ownerTransaction(uid,async db=>{await db.execute("DELETE FROM ai_conversation_v2_attachments WHERE idPengguna=? AND expiresAt<=UTC_TIMESTAMP(6)",[uid]);const [rows]=await db.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM ai_conversation_v2_attachments WHERE idPengguna=?",[uid]);if(Number(rows[0].n)>=30)fail(409,"ATTACHMENT_LIMIT","Wait for existing attachments to expire");const id=randomUUID(),expiresAt=new Date(Date.now()+60*60_000).toISOString();await db.execute("INSERT INTO ai_conversation_v2_attachments (idAttachment,idPengguna,sourceType,extractedText,expiresAt,createdAt) VALUES (?,?,?,?,?,UTC_TIMESTAMP(6))",[id,uid,sourceType,text,sqlDate(expiresAt)]);return {attachmentId:id,sourceType,extractedText:text,requiresReview:true,expiresAt};});}

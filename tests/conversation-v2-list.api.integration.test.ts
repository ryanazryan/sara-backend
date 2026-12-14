import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

test("V2 conversation list: owned previews, search, paging, live status and media provenance",async()=>{
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");if(process.env.NODE_ENV!=="test"||process.env.DB_HOST!=="127.0.0.1"||db[0].db!=="sara_migration_test"){await pool.end();throw Error("Refusing non-local-test database");}
  const previous=process.env.CONVERSATION_V2_ENABLED;process.env.CONVERSATION_V2_ENABLED="true";
  const users:number[]=[];const server=app.listen(0,"127.0.0.1");
  try {
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    for(let i=0;i<2;i++){const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["List QA",`${randomUUID()}@example.test`,"test-dummy"]);users.push(r.insertId);}
    const token=await issueAccessToken(users[0]);const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v2/ai/conversations`;
    async function get(q="",auth=token){const r=await fetch(base+q,{headers:auth?{Authorization:`Bearer ${auth}`}:{}});return {status:r.status,body:await r.json() as any};}
    async function thread(owner:number,title:string,order:number,version=2){const id=randomUUID();await pool.execute("INSERT INTO ai_conversations(idConversation,idPengguna,title,timeZone,apiVersion,turnRevision,createdAt,updatedAt) VALUES (?,?,?,'Asia/Makassar',?,0,UTC_TIMESTAMP(6),DATE_SUB(UTC_TIMESTAMP(6),INTERVAL ? SECOND))",[id,owner,title,version,order]);return id;}
    async function message(id:string,role:string,content:object){await pool.execute("INSERT INTO ai_conversation_messages(idConversation,role,contentJson,createdAt) VALUES (?,?,?,UTC_TIMESTAMP(6))",[id,role,JSON.stringify(content)]);}
    const start=new Date(Date.now()+86400000).toISOString().slice(0,19)+"Z";
    const item=(time:string|null=start)=>({itemId:randomUUID(),structuredDraft:{namaAktivitas:"QA",waktuMulai:time,reminderTriggerAt:null,idKegiatan:null,catatan:null},missingFields:time?[]:["waktuMulai"],issues:[],state:time?"READY":"NEEDS_CLARIFICATION"});
    async function draft(id:string,items:object[],expired=false,saved=false){await pool.execute("INSERT INTO ai_conversation_v2_drafts(idDraft,idConversation,draftVersion,itemsJson,expiresAt,createdAt,confirmedHash,savedJson) VALUES (?,?,1,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL ? MINUTE),UTC_TIMESTAMP(6),?,?)",[randomUUID(),id,JSON.stringify(items),expired?-1:15,saved?"a".repeat(64):null,saved?"[]":null]);}
    const saved=await thread(users[0],"Algoritma %_",0);await message(saved,"USER",{text:"Jadwalkan algoritma"});await message(saved,"ASSISTANT",{reply:"Jadwal tersimpan",status:"saved",saved:[{secret:"not-a-preview"}]});await draft(saved,[item()],false,true);
    const image=await thread(users[0],"Foto catatan",10);await message(image,"USER",{text:"private extraction",attachmentIds:[randomUUID()],sourceTypes:["IMAGE"]});await message(image,"ASSISTANT",{reply:"Dua jadwal ditemukan",status:"draft_ready"});const second=new Date(Date.parse(start)+3600000).toISOString();await draft(image,[item(),item(second)]);
    const conflict=await thread(users[0],"Review desain",20);await message(conflict,"ASSISTANT",{reply:"Cek jadwal",status:"draft_ready"});await draft(conflict,[item()]);
    const [activity]=await pool.execute<ResultSetHeader>("INSERT INTO Aktivitas(idPengguna,namaAktivitas,waktuMulai,status) VALUES (?,?,?,'TO DO')",[users[0],"Busy QA",start.slice(0,19).replace("T"," ")]);
    const clarify=await thread(users[0],"Klarifikasi",30);await draft(clarify,[item(null)]);
    const expired=await thread(users[0],"Expired",40);await draft(expired,[item()],true);
    const empty=await thread(users[0],"Kosong",50);
    const long=await thread(users[0],"Panjang",60);await message(long,"ASSISTANT",{reply:"😀".repeat(170),status:"informational"});
    const legacy=await thread(users[0],"Legacy media",70);await message(legacy,"USER",{text:"private extraction",attachmentIds:[randomUUID()]});
    await thread(users[0],"V1 secret",80,1);await thread(users[1],"Other account secret",0);
    assert.equal((await get("","")).status,401);
    const page=await get("?limit=2");assert.equal(page.status,200,JSON.stringify(page.body));assert.deepEqual(page.body.data.map((x:any)=>x.idConversation),[saved,image]);assert.deepEqual(page.body.pagination,{limit:2,offset:0,count:2,total:8,hasMore:true,nextOffset:2});
    const a=page.body.data[0];assert.equal(a.messageCount,2);assert.equal(a.status,"saved");assert.equal(a.draftCount,0);assert.equal(a.lastMessage.text,"Jadwal tersimpan");assert.ok(a.lastMessage.createdAt);assert.ok(!JSON.stringify(a).includes("not-a-preview"));
    const all=await get("?limit=100");const byId=new Map<string,any>(all.body.data.map((x:any)=>[x.idConversation,x]));assert.equal(byId.size,8);assert.equal(byId.get(image).sourceType,"IMAGE");assert.equal(byId.get(image).draftCount,2);assert.equal(byId.get(image).status,"conflict");assert.equal(byId.get(conflict).hasConflicts,true);assert.equal(byId.get(conflict).status,"conflict");assert.equal(byId.get(clarify).status,"needs_clarification");assert.equal(byId.get(expired).status,"expired");assert.equal(byId.get(expired).draftCount,0);assert.equal(byId.get(empty).lastMessage,null);assert.equal(byId.get(empty).messageCount,0);assert.equal(Array.from(byId.get(long).lastMessage.text).length,160);assert.equal(byId.get(legacy).lastMessage.text,"[Lampiran]");assert.equal(byId.get(legacy).sourceType,"ATTACHMENT");assert.equal(all.body.pagination.hasMore,false);assert.equal(all.body.pagination.nextOffset,null);
    await pool.execute("UPDATE Aktivitas SET status='DONE' WHERE idAktivitas=? AND idPengguna=?",[activity.insertId,users[0]]);
    const changed=await get("?q=review%20desain");assert.equal(changed.body.data[0].status,"draft_ready");assert.equal(changed.body.data[0].hasConflicts,false);
    for(const q of ["ALGORITMA","%25_","Jadwal%20tersimpan"]){const r=await get("?q="+q);assert.equal(r.status,200);assert.equal(r.body.pagination.total,1);assert.equal(r.body.data[0].idConversation,saved);}
    for(const q of ["Other%20account%20secret","V1%20secret","private%20extraction"]){const r=await get("?q="+q);assert.equal(r.body.pagination.total,0);}
    const last=await get("?limit=3&offset=6");assert.equal(last.body.pagination.count,2);assert.equal(last.body.pagination.hasMore,false);assert.equal(last.body.pagination.nextOffset,null);
    assert.equal((await get("?q=a&q=b")).status,422);assert.equal((await get("?q="+"x".repeat(101))).status,422);assert.equal((await get("?limit=101")).status,422);
    // Exercise multiple latest drafts, internal overlap, owner-scoped busy checks and legacy sources.
    const foreignBusy=await pool.execute<ResultSetHeader>("INSERT INTO Aktivitas(idPengguna,namaAktivitas,waktuMulai,status) VALUES (?,?,?,'TO DO')",[users[1],"Other busy",second.slice(0,19).replace("T"," ")]);
    assert.ok(foreignBusy[0].insertId);
    const internal=await thread(users[0],"Internal overlap",90);await draft(internal,[item(second),item(second)]);
    const ownAttachment=randomUUID(),foreignAttachment=randomUUID();
    for(const [id,owner,kind] of [[ownAttachment,users[0],"DOCUMENT"],[foreignAttachment,users[1],"VOICE"]] as const)await pool.execute("INSERT INTO ai_conversation_v2_attachments(idAttachment,idPengguna,sourceType,extractedText,expiresAt,createdAt) VALUES (?,?,?,'private QA',DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 1 HOUR),UTC_TIMESTAMP(6))",[id,owner,kind]);
    const doc=await thread(users[0],"Legacy document",91);await message(doc,"USER",{attachmentIds:[ownAttachment]});await draft(doc,[item(second)]);
    const foreign=await thread(users[0],"Legacy foreign",92);await message(foreign,"USER",{attachmentIds:[foreignAttachment]});
    const mixed=await thread(users[0],"Mixed source",93);await message(mixed,"USER",{attachmentIds:[randomUUID(),randomUUID()],sourceTypes:["IMAGE","VOICE"]});
    const batchPage=await get("?limit=100");assert.equal(batchPage.status,200,JSON.stringify(batchPage.body));
    const batchById=new Map<string,any>(batchPage.body.data.map((x:any)=>[x.idConversation,x]));
    assert.equal(batchById.get(internal).status,"conflict");assert.equal(batchById.get(doc).status,"draft_ready");assert.equal(batchById.get(doc).sourceType,"DOCUMENT");assert.equal(batchById.get(foreign).sourceType,"ATTACHMENT");assert.equal(batchById.get(mixed).sourceType,"MIXED");
    // A fresh account has a separate read budget; exercise the real middleware.
    const otherToken=await issueAccessToken(users[1]);
    for(let i=0;i<60;i++)assert.equal((await get("?limit=1",otherToken)).status,200);
    const limited=await get("?limit=1",otherToken);assert.equal(limited.status,429);assert.equal(limited.body.code,"CONVERSATION_LIST_RATE_LIMITED");
    assert.equal((await get("?limit=1",token)).status,200);
  } finally {
    if(previous===undefined)delete process.env.CONVERSATION_V2_ENABLED;else process.env.CONVERSATION_V2_ENABLED=previous;
    await new Promise<void>(resolve=>server.close(()=>resolve()));try{for(const id of users){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);}}finally{await pool.end();}
  }
});

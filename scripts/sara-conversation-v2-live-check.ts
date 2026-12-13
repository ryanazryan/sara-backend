// Manual real-provider check. NOT part of the automated regression runner.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
async function main(){
  let uid:number|undefined;let server:ReturnType<typeof app.listen>|undefined;
  try{
    if(process.env.NODE_ENV!=="test"||process.env.DB_NAME!=="sara_migration_test"||process.env.DB_HOST!=="127.0.0.1")throw Error("Refusing non-local-test environment");
    const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");if(db[0].db!=="sara_migration_test")throw Error("Refusing non-test database");
    if(process.env.CONVERSATION_V2_ENABLED!=="true"||!process.env.LLM_API_KEY?.trim())throw Error("Enable V2 and configure the real LLM_API_KEY in the local environment");
    const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["V2 live QA",`${randomUUID()}@example.test`,"test-dummy"]);uid=r.insertId;
    const token=await issueAccessToken(uid);server=app.listen(0,"127.0.0.1");const listener=server;await new Promise<void>((resolve,reject)=>{if(listener.listening)return resolve();listener.once("listening",resolve);listener.once("error",reject);});
    const url=`http://127.0.0.1:${(listener.address() as AddressInfo).port}/api/v2/ai/conversation`;
    async function call(body:object){const response=await fetch(url,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify(body)});const data=await response.json() as any;if(!response.ok)throw Error(`HTTP ${response.status}: ${String(data.code??"ERROR")} ${String(data.message??"")}`);return data.data;}
    const count=async()=>{const [rows]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM Aktivitas WHERE idPengguna=?",[uid]);return Number(rows[0].n);};
    const message=(conversationId:string|null,text:string)=>call({conversationId,clientTurnId:randomUUID(),action:"message",text,timeZone:"Asia/Makassar",locale:"id-ID"});
    const a=await message(null,"Besok saya mau belajar algoritma, belum menentukan jamnya.");console.log("Initial:",a.status,a.draft?.structuredDraft);assert.equal(a.status,"needs_clarification");assert.equal(await count(),0);
    const b=await message(a.conversationId,"Jam 10.00 pagi aja.");console.log("Clarification:",b.status,b.draft?.structuredDraft);assert.equal(b.status,"draft_ready");assert.ok(/algoritma/i.test(b.draft.structuredDraft.namaAktivitas));
    const c=await message(a.conversationId,"Ubah ke jam 19.00, ingatkan 30 menit sebelumnya.");console.log("Revision:",c.status,c.draft?.structuredDraft);assert.equal(c.status,"draft_ready");assert.ok(/algoritma/i.test(c.draft.structuredDraft.namaAktivitas));
    const start=Date.parse(c.draft.structuredDraft.waktuMulai),reminder=Date.parse(c.draft.structuredDraft.reminderTriggerAt);assert.equal(start-reminder,30*60_000);const format=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Makassar",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});assert.equal(format.format(new Date(start)),"19:00");
    const ack=await message(a.conversationId,"Oke");assert.equal(ack.status,"awaiting_confirmation");assert.equal(await count(),0);
    const body={conversationId:a.conversationId,clientTurnId:randomUUID(),action:"confirm",confirmation:{draftVersion:ack.draft.version}};const saved=await call(body);assert.equal(saved.status,"saved");assert.equal(saved.saved[0].activity.status,"TO DO");assert.ok(saved.saved[0].reminder.idReminder);const replay=await call(body);assert.equal(replay.replayed,true);assert.equal(await count(),1);
    console.log("PASS: real Gemini contextual clarification, revision, acknowledgement, explicit save, reminder and replay");
  }finally{if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));try{if(uid!==undefined){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[uid]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[uid]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[uid]);}}finally{await pool.end();}}
}
main().catch(e=>{console.error("FAIL:",e instanceof Error?e.message:"Unexpected failure");process.exitCode=1;});

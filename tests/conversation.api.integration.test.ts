import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import type {AddressInfo} from "node:net";
import type {ResultSetHeader,RowDataPacket} from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import {issueAccessToken} from "../src/services/auth.service.js";
const iso=(ms:number)=>new Date(ms).toISOString().slice(0,19)+"Z";
test("conversation ownership, immutable revisions, conflicts, confirmation and history",async()=>{
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");if(db[0].db!=="sara_migration_test"){await pool.end();throw new Error("Refusing non-test database");}
  const prevKey=process.env.LLM_API_KEY;delete process.env.LLM_API_KEY;
  const ids:number[]=[];const server=app.listen(0,"127.0.0.1");
  try{
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    for(let i=0;i<2;i++){const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Conversation test",`${randomUUID()}@example.test`,"test-dummy"]);ids.push(r.insertId);}
    const a=await issueAccessToken(ids[0]),b=await issueAccessToken(ids[1]);
    const call=async(method:string,path:string,token:string,body?:object)=>{const r=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,requestId:r.headers.get("x-request-id"),body:r.status===204?null:await r.json() as any};};
    const create=await call("POST","/ai/conversations",a,{title:"Meeting",timeZone:"Asia/Makassar"});assert.equal(create.status,201);const path=`/ai/conversations/${create.body.data.idConversation}`;
    assert.equal((await call("GET",path,b)).status,404);assert.equal((await call("GET","/ai/conversations",b)).body.data.length,0);
    const m=await call("POST",path+"/messages",a,{text:"Ingatkan saya meeting besok jam 8",expectedInterpretationId:null});assert.equal(m.status,201);assert.equal(m.body.data.preview.state,"NEEDS_CLARIFICATION");const old=m.body.data.activeInterpretationId;
    const when=Date.now()+4*3600000,start=iso(when),end=iso(when+3600000),reminder=iso(when-1800000);
    const busy=await call("POST","/aktivitas",a,{namaAktivitas:"Busy",waktuMulai:start,waktuSelesai:end});assert.equal(busy.status,201);
    assert.equal((await call("POST",path+"/revise",b,{expectedInterpretationId:old,overrides:{waktuMulai:start,reminderTriggerAt:reminder}})).status,404);
    assert.equal((await call("POST",path+"/revise",a,{expectedInterpretationId:old,overrides:{waktuMulai:start}})).status,422);
    const revision=await call("POST",path+"/revise",a,{expectedInterpretationId:old,overrides:{waktuMulai:start,reminderTriggerAt:reminder,catatan:"API"}});assert.equal(revision.status,201);const ready=revision.body.data.activeInterpretationId;assert.equal(revision.body.data.preview.state,"READY");
    assert.equal((await call("GET",`/ai/interpretations/${old}`,a)).body.data.state,"SUPERSEDED");
    const stale=await call("POST",`/ai/interpretations/${old}/confirm`,a,{});assert.equal(stale.status,409);assert.equal(stale.body.code,"DRAFT_SUPERSEDED");
    assert.equal((await call("POST",path+"/revise",a,{expectedInterpretationId:old,overrides:{catatan:"stale"}})).status,409);
    assert.equal((await call("POST",`/ai/interpretations/${ready}/confirm`,a,{})).status,409);
    assert.equal((await call("GET",`/ai/interpretations/${ready}/conflicts`,b)).status,404);
    const conflicts=await call("GET",`/ai/interpretations/${ready}/conflicts`,a);assert.equal(conflicts.status,200);assert.equal(conflicts.body.data.conflicts.length,1);const option=conflicts.body.data.options[0];assert.equal(option.waktuMulai,end);
    const revisions=await Promise.all([call("POST",path+"/revise",a,{expectedInterpretationId:ready,overrides:option}),call("POST",path+"/revise",a,{expectedInterpretationId:ready,overrides:option})]);assert.deepEqual(revisions.map(r=>r.status).sort(),[201,409]);const final=revisions.find(r=>r.status===201)!.body.data.activeInterpretationId;
    const confirmation=await call("POST",`/ai/interpretations/${final}/confirm`,a,{});assert.equal(confirmation.status,201);const activityId=confirmation.body.data.activity.idAktivitas;assert.equal(confirmation.body.data.activity.catatan,"API");
    const replay=await call("POST",`/ai/interpretations/${final}/confirm`,a,{});assert.equal(replay.status,200);assert.equal(replay.body.replayed,true);
    const history=await call("GET",`/aktivitas/${activityId}/history`,a);assert.equal(history.body.data.length,1);assert.equal(history.body.data[0].actorSource,"NLP_CONFIRM");assert.equal(history.body.data[0].actorIdPengguna,ids[0]);assert.equal(history.body.data[0].actorReferenceId,final);assert.equal(history.body.data[0].requestId,confirmation.requestId);
    const detail=await call("GET",path,a);assert.equal(detail.body.data.activeDraft.state,"CONFIRMED");assert.equal(detail.body.data.messages.length,6);
    const next=await call("POST",path+"/messages",a,{text:"Buat aktivitas laporan",expectedInterpretationId:final});assert.equal(next.status,201);const nextId=next.body.data.activeInterpretationId;assert.equal((await call("DELETE",path,b)).status,404);assert.equal((await call("DELETE",path,a)).status,204);assert.equal((await call("GET",path,a)).status,404);assert.equal((await call("POST",`/ai/interpretations/${nextId}/confirm`,a,{})).status,409);assert.equal((await call("GET",`/aktivitas/${activityId}`,a)).status,200);
  }finally{if(prevKey===undefined)delete process.env.LLM_API_KEY;else process.env.LLM_API_KEY=prevKey;await new Promise<void>(r=>server.close(()=>r()));try{for(const id of ids){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);}}finally{await pool.end();}}
});

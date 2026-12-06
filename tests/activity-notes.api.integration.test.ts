import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

test("notes, atomic inline reminders, ownership, history and rollback",async()=>{
  const users:number[]=[];
  let server:ReturnType<typeof app.listen>|undefined;
  try {
    const [db]=await pool.query<(RowDataPacket & {db:string})[]>("SELECT DATABASE() AS db");
    assert.equal(db[0]?.db,"sara_migration_test");
    for (let i=0;i<2;i++) {
      const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Notes test",randomUUID()+"@example.test","test-only-dummy-hash"]);
      users.push(r.insertId);
    }
    const token=await issueAccessToken(users[0]),other=await issueAccessToken(users[1]);
    server=app.listen(0,"127.0.0.1");
    const listening=server;
    await new Promise<void>((resolve,reject)=>{if(listening.listening)return resolve();listening.once("listening",resolve);listening.once("error",reject)});
    const base="http://127.0.0.1:"+(listening.address() as AddressInfo).port+"/api";
    async function call(method:string,url:string,body?:unknown,bearer=token){const r=await fetch(base+url,{method,headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,json:r.status===204?null:await r.json()};}
    const count=async()=>{const [rows]=await pool.execute<(RowDataPacket & {n:number})[]>("SELECT COUNT(*) n FROM Aktivitas WHERE idPengguna=?",[users[0]]);return Number(rows[0].n)};
    const start=new Date(Date.now()+7200000).toISOString(),triggerAt=new Date(Date.now()+3600000).toISOString();
    assert.equal((await call("POST","/aktivitas",{namaAktivitas:"Invalid",waktuMulai:start,reminder:{triggerAt:"2000-01-01T00:00:00Z"}})).status,422);
    assert.equal(await count(),0);
    const create=await call("POST","/aktivitas",{namaAktivitas:"Belajar",catatan:"Slide demo",waktuMulai:start,reminder:{triggerAt}});
    assert.equal(create.status,201);assert.equal(create.json.data.catatan,"Slide demo");
    const id=create.json.data.idAktivitas,rid=create.json.reminder.idReminder;
    assert.equal(create.json.reminder.idAktivitas,id);assert.equal(await count(),1);
    const reminders=await call("GET","/aktivitas/"+id+"/reminders");
    assert.equal(reminders.status,200);assert.equal(reminders.json.data.length,1);assert.equal(reminders.json.data[0].idReminder,rid);
    assert.equal((await call("GET","/aktivitas/"+id,undefined,other)).status,404);
    assert.equal((await call("PATCH","/aktivitas/"+id,{catatan:"Other"},other)).status,404);
    assert.equal((await call("PATCH","/aktivitas/"+id,{catatan:"Update"})).json.data.catatan,"Update");
    const next=new Date(Date.now()+10800000).toISOString();
    assert.equal((await call("PATCH","/aktivitas/"+id,{waktuMulai:next})).status,200);
    const updated=await call("GET","/reminders/"+rid);assert.equal(updated.status,200);assert.equal(updated.json.data.revision,2);
    assert.equal((await call("GET","/aktivitas/"+id)).json.data.catatan,"Update");
    assert.equal((await call("PATCH","/aktivitas/"+id,{catatan:null})).json.data.catatan,null);
    assert.equal((await call("DELETE","/aktivitas/"+id)).status,204);
    const history=await call("GET","/aktivitas/"+id+"/history");assert.equal(history.status,200);
    const entries=history.json.data;
    const changes=(e:any)=>typeof e.changes==="string"?JSON.parse(e.changes):e.changes;
    assert.equal(changes(entries.find((e:any)=>e.eventType==="CREATED")).after.catatan,"Slide demo");
    assert.ok(entries.some((e:any)=>e.eventType==="UPDATED"&&changes(e).before.catatan==="Slide demo"&&changes(e).after.catatan==="Update"));
    assert.equal(changes(entries.find((e:any)=>e.eventType==="DELETED")).before.catatan,null);
    // Force a real database write failure after the activity insert without
    // touching global schema: an isolated transaction proves trigger rollback.
    const conn=await pool.getConnection();
    try {await conn.beginTransaction();const [r]=await conn.execute<ResultSetHeader>("INSERT INTO Aktivitas (idPengguna,namaAktivitas,status,catatan) VALUES (?,?,'TO DO',?)",[users[0],"Rollback test","not persisted"]);await assert.rejects(conn.execute("INSERT INTO activity_reminders (idAktivitas,triggerAt,status,createdAt,updatedAt) VALUES (?,UTC_TIMESTAMP(),'INVALID',UTC_TIMESTAMP(),UTC_TIMESTAMP())",[r.insertId]));await conn.rollback();}finally{await conn.rollback();conn.release()}
    assert.equal(await count(),0);
    // Exercise NLP confirmation without external provider using an owned READY draft.
    const draftId=randomUUID();const draftTime=new Date(Date.now()+14400000).toISOString().slice(0,19)+"Z";
    await pool.execute("INSERT INTO nlp_interpretations (idInterpretation,idPengguna,intent,state,structuredDraft,missingFields,issues,timeZone,referenceAt,expiresAt) VALUES (?,?,?,'READY',?,?,?,'Asia/Jakarta',UTC_TIMESTAMP(),DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))",[draftId,users[0],"CREATE_ACTIVITY",JSON.stringify({namaAktivitas:"NLP notes",waktuMulai:draftTime,reminderTriggerAt:null,idKegiatan:null,catatan:"Draft note"}),"[]","[]"]);
    const confirmed=await call("POST","/ai/interpretations/"+draftId+"/confirm",{overrides:{catatan:"Confirmed note"}});
    assert.equal(confirmed.status,201);assert.equal(confirmed.json.data.activity.catatan,"Confirmed note");
    const replay=await call("POST","/ai/interpretations/"+draftId+"/confirm",{overrides:{catatan:"Confirmed note"}});assert.equal(replay.status,200);assert.equal(replay.json.replayed,true);
    assert.equal((await call("POST","/ai/interpretations/"+draftId+"/confirm",{overrides:{catatan:"Different"}})).status,409);
  } finally {
    try {if(server)await new Promise<void>((resolve,reject)=>server!.close(e=>e?reject(e):resolve()));}finally{
      try{for(const id of users){await pool.execute("DELETE FROM nlp_interpretations WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM aktivitas_history WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);}}finally{await pool.end()}
    }
  }
});

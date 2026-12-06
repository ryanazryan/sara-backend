import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import type {AddressInfo} from "node:net";
import type {ResultSetHeader,RowDataPacket} from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import {createSession} from "../src/services/session.service.js";
import {issueAccessToken} from "../src/services/auth.service.js";
import {dispatchNotifications} from "../src/services/notification.service.js";
import {processDueReminders} from "../src/services/reminder.service.js";

test("MVP timeline, conflict policy, persistent dismissal and session-bound device privacy",async()=>{
 const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
 if(db[0].db!=="sara_migration_test"){await pool.end();throw Error("Refusing non-test database");}
 const ids:number[]=[];const server=app.listen(0,"127.0.0.1");
 try{
  await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
  const base="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api";
  for(let i=0;i<2;i++){const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["MVP test",randomUUID()+"@example.test","dummy"]);ids.push(r.insertId);}
  const a=await createSession(ids[0],0,{deviceName:"A",platform:"android"}),b=await createSession(ids[1],0,{deviceName:"B",platform:"android"});
  if(a.kind!=="ok"||b.kind!=="ok")throw Error("Session creation failed");
  const token=a.data.token,other=b.data.token;
  const call=async(method:string,path:string,body?:unknown,bearer=token)=>{const r=await fetch(base+path,{method,headers:{Authorization:"Bearer "+bearer,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,json:r.status===204?null:await r.json() as any};};
  const now=Date.now(),iso=(ms:number)=>new Date(now+ms).toISOString().slice(0,19)+"Z";
  const p=await call("POST","/aktivitas",{namaAktivitas:"MVP point",waktuMulai:iso(7200000)});assert.equal(p.status,201);const id=p.json.data.idAktivitas;
  const conflictQuery=new URLSearchParams({startAt:iso(7500000),endAt:iso(7800000)});
  assert.equal((await call("GET","/schedule/conflicts?"+conflictQuery)).json.data.conflicts[0].idAktivitas,id);
  const suggestion=await call("POST","/assistant/suggestions",{activityId:id,windowStart:iso(10800000),windowEnd:iso(18000000),durationMinutes:30});assert.equal(suggestion.status,201,JSON.stringify(suggestion.json));
  const path="/assistant/suggestions/"+suggestion.json.data.id;
  assert.equal((await call("POST",path+"/dismiss",{},other)).status,404);
  assert.equal((await call("POST",path+"/dismiss",{})).status,204);assert.equal((await call("POST",path+"/dismiss",{})).status,204);
  assert.equal((await call("GET",path)).json.data.state,"DISMISSED");assert.equal((await call("POST",path+"/confirm",{slotIndex:0})).json.code,"SUGGESTION_DISMISSED");
  const fcmToken="mock-"+randomUUID(),deviceBody={installationId:"mvp-"+randomUUID(),platform:"android",notificationPermission:"GRANTED",fcmToken};
  assert.equal((await call("POST","/devices",deviceBody,await issueAccessToken(ids[0]))).status,409);
  const device=await call("POST","/devices",deviceBody);assert.equal(device.status,201,JSON.stringify(device.json));
  assert.equal((await call("POST","/devices",{...deviceBody,installationId:"other-"+randomUUID()},other)).status,409);
  const [rem]=await pool.execute<ResultSetHeader>("INSERT INTO activity_reminders(idAktivitas,triggerAt,status,createdAt,updatedAt) VALUES (?,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 SECOND),'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[id]);
  await processDueReminders(500);
  const timeline=await call("GET","/history/timeline");assert.equal(timeline.status,200,JSON.stringify(timeline.json));assert.ok(timeline.json.data.some((x:any)=>x.eventType==="REMINDER_DUE"));assert.ok(timeline.json.data.some((x:any)=>x.eventType==="ACTIVITY_CREATED"));assert.equal((await call("GET","/history/timeline",undefined,other)).json.pagination.total,0);
  assert.equal((await call("POST","/aktivitas/"+id+"/status",{status:"DONE"})).status,200);
  assert.equal((await call("GET","/schedule/conflicts?"+conflictQuery)).json.data.conflicts.length,0);
  const completed=await call("GET","/history/timeline");assert.ok(completed.json.data.some((x:any)=>x.eventType==="ACTIVITY_COMPLETED"));
  assert.equal((await call("GET","/reminders/"+rem.insertId)).json.data.status,"CANCELLED");
  // A different active session belonging to the same account must survive logout.
  const extra=await createSession(ids[0],0,{deviceName:"Extra",platform:"android"});if(extra.kind!=="ok")throw Error("Session creation failed");
  const d2=await call("POST","/devices",{...deviceBody,installationId:"extra-"+randomUUID(),fcmToken:"mock-"+randomUUID()},extra.data.token);assert.equal(d2.status,201);
  assert.equal((await call("POST","/auth/logout",{})).status,204);
  const [rows]=await pool.execute<RowDataPacket[]>("SELECT active,tokenHash FROM notification_devices WHERE idDevice=?",[device.json.data.idDevice]);assert.equal(rows[0].active,0);assert.equal(rows[0].tokenHash,null);
  const [live]=await pool.execute<RowDataPacket[]>("SELECT active FROM notification_devices WHERE idDevice=?",[d2.json.data.idDevice]);assert.equal(live[0].active,1);
  assert.equal((await call("POST","/devices",{...deviceBody,installationId:"switch-"+randomUUID()},other)).status,201);
  const [next]=await pool.execute<ResultSetHeader>("INSERT INTO Aktivitas(idPengguna,namaAktivitas,status) VALUES (?,?,'TO DO')",[ids[0],"Private activity"]);
  await pool.execute("INSERT INTO activity_reminders(idAktivitas,triggerAt,status,createdAt,updatedAt) VALUES (?,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 SECOND),'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[next.insertId]);
  const sent:Array<{token:string;body:string}>=[];const report=await dispatchNotifications(async payload=>{sent.push(payload);return "mock";});assert.equal(report.accepted,1);assert.equal(sent.length,1);assert.notEqual(sent[0].token,fcmToken);assert.doesNotMatch(sent[0].body,/Private activity/);
 }finally{try{for(const id of ids){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);}}finally{await new Promise<void>(r=>server.close(()=>r()));await pool.end();}}
});

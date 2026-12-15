import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { localDayBounds,utcSql } from "../src/services/dashboard-time.service.js";
import { processDueReminders } from "../src/services/reminder.service.js";

test("dashboard, filtered activities and account-level reminder inbox enforce ownership and preserve existing API behavior",async()=>{
  const [db]=await pool.query<(RowDataPacket&{db:string})[]>("SELECT DATABASE() AS db");
  if(db[0]?.db!=="sara_migration_test"){await pool.end();throw new Error("Refusing to write outside sara_migration_test");}
  const users:number[]=[];const server=app.listen(0,"127.0.0.1");
  try{
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const createUser=async()=>{const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Dashboard test",`${randomUUID()}@example.test`,"test-only-hash"]);users.push(r.insertId);return r.insertId;};
    const a=await createUser(),b=await createUser(),tokenA=await issueAccessToken(a),tokenB=await issueAccessToken(b);
    // Test response structure at the HTTP boundary, not by mocking SQL.
    const call=async(method:string,path:string,token=tokenA,body?:unknown)=>{const r=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,json:await r.json()};};
    const bounds=localDayBounds("Asia/Makassar"),start=Date.parse(bounds.from),end=Date.parse(bounds.to);
    const sql=(ms:number)=>utcSql(new Date(ms).toISOString());
    const activity=async(uid:number,name:string,time:number|null,status="TO DO",finish:number|null=null)=>{const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Aktivitas (idPengguna,namaAktivitas,waktuMulai,waktuSelesai,status,kategori,prioritas) VALUES (?,?,?,?,?,?,?)",[uid,name,time===null?null:sql(time),finish===null?null:sql(finish),status,"Kuliah","Tinggi"]);return r.insertId;};
    const done=await activity(a,"Review 100%_",start+3600000,"DONE");
    const pending=await activity(a,"Meeting",start+7200000);
    await activity(a,"Cancelled",start+10800000,"CANCELLED");
    await activity(a,"Cross midnight",start-3600000,"TO DO",start+1800000);
    const next=await activity(a,"Upcoming",end+3600000);
    await activity(a,"Unscheduled",null);
    await activity(a,"Review 100AB",null,"DONE");
    const foreign=await activity(b,"Foreign",start+3600000);
    const reminder=async(id:number)=>{const [r]=await pool.execute<ResultSetHeader>("INSERT INTO activity_reminders (idAktivitas,triggerAt,status,createdAt,updatedAt) VALUES (?,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 SECOND),'PENDING',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",[id]);return r.insertId;};
    await reminder(pending);await reminder(pending);await reminder(foreign);
    // No FCM device exists. The worker promotion alone must create inbox events.
    await processDueReminders(500);await processDueReminders(500);
    const d=await call("GET","/dashboard/overview?timeZone=Asia/Makassar&todayLimit=1");assert.equal(d.status,200,JSON.stringify(d.json));assert.deepEqual([d.json.data.summary.totalToday,d.json.data.summary.completedToday,d.json.data.summary.pendingToday,d.json.data.summary.cancelledToday],[4,1,2,1]);assert.equal(d.json.data.todayActivities.length,1);assert.deepEqual(d.json.data.upcomingActivities.map((x:{idAktivitas:number})=>x.idAktivitas),[...(start+7200000>=Math.floor(Date.parse(d.json.data.generatedAt)/1000)*1000?[pending]:[]),next]);assert.equal(d.json.data.unreadNotificationCount,2);
    const full=await call("GET","/dashboard/overview?timeZone=Asia/Makassar");assert.equal(full.json.data.todayActivities.find((x:{idAktivitas:number})=>x.idAktivitas===pending).hasReminder,true);assert.equal(full.json.data.todayActivities.find((x:{idAktivitas:number})=>x.idAktivitas===done).hasReminder,false);
    assert.equal((await call("GET","/dashboard/overview?timeZone=invalid")).status,422);
    const search=await call("GET","/aktivitas?q=100%25_&status=DONE&kategori=Kuliah&prioritas=Tinggi&sort=nameAsc&limit=1");assert.equal(search.status,200,JSON.stringify(search.json));assert.equal(search.json.data[0].idAktivitas,done);assert.equal(search.json.pagination.total,1);
    const range=new URLSearchParams({from:bounds.from,to:bounds.to,sort:"startAsc"});
    const filtered=await call("GET","/aktivitas?"+range.toString());assert.equal(filtered.status,200);assert.equal(filtered.json.pagination.total,3);assert.equal(filtered.json.data[0].idAktivitas,done);
    assert.equal((await call("GET","/aktivitas?sort=__proto__")).status,422);assert.equal((await call("GET","/aktivitas?q=Foreign")).json.pagination.total,0);
    const list=await call("GET","/notifications/inbox?read=unread&limit=1");assert.equal(list.status,200,JSON.stringify(list.json));assert.equal(list.json.unreadCount,2);assert.equal(list.json.pagination.total,2);assert.equal(list.json.data.length,1);
    const id=list.json.data[0].idInbox;assert.equal(typeof id,"string");assert.equal(list.json.data[0].title,"Meeting");assert.equal(list.json.data[0].readAt,null);
    assert.equal((await call("PATCH",`/notifications/inbox/${id}/read`,tokenB,{})).status,404);
    const read=await call("PATCH",`/notifications/inbox/${id}/read`,tokenA,{});assert.equal(read.status,200);assert.ok(read.json.data.readAt);
    const repeat=await call("PATCH",`/notifications/inbox/${id}/read`,tokenA,{});assert.equal(repeat.json.data.readAt,read.json.data.readAt);
    assert.equal((await call("GET","/notifications/inbox?read=read")).json.pagination.total,1);
    const all=await call("POST","/notifications/inbox/read-all",tokenA,{});assert.equal(all.status,200);assert.equal(all.json.data.markedRead,1);
    assert.equal((await call("POST","/notifications/inbox/read-all",tokenA,{})).json.data.markedRead,0);
    assert.equal((await call("GET","/notifications/inbox")).json.unreadCount,0);assert.equal((await call("GET","/notifications/inbox",tokenB)).json.unreadCount,1);
    assert.equal((await call("GET","/notifications")).json.data.length,0,"delivery endpoint remains independent of inbox");
    assert.equal((await call("GET","/dashboard/overview?timeZone=Asia/Makassar")).json.data.unreadNotificationCount,0);
    // Reminders and inbox events cascade when activity is deleted.
    assert.equal((await fetch(base+`/aktivitas/${pending}`,{method:"DELETE",headers:{Authorization:`Bearer ${tokenA}`}})).status,204);
    assert.equal((await call("GET","/notifications/inbox")).json.pagination.total,0);
  }finally{
    try{for(const uid of users){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[uid]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[uid]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[uid]);}}
    finally{try{await new Promise<void>((resolve,reject)=>server.close((error?:Error)=>error?reject(error):resolve()));}finally{await pool.end();}}
  }
});

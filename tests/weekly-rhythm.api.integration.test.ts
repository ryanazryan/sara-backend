import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { localWeekBounds, utcSql } from "../src/services/dashboard-time.service.js";
import { readWeeklyRhythm } from "../src/services/weekly-rhythm.service.js";
import { readSnapshot } from "../src/services/read-snapshot.service.js";

test("weekly rhythm HTTP contract, owner isolation, local start-date grouping and exact week boundaries", async () => {
  const [database] = await pool.query<(RowDataPacket & { db: string })[]>("SELECT DATABASE() AS db");
  if (database[0]?.db !== "sara_migration_test") { await pool.end(); throw new Error("Refusing to write outside sara_migration_test"); }
  const users: number[] = [];
  const server = app.listen(0,"127.0.0.1");
  try {
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    const createUser = async () => {
      const [r] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Weekly rhythm test",`${randomUUID()}@example.test`,"test-only-hash"]);
      users.push(r.insertId); return r.insertId;
    };
    const a=await createUser(), b=await createUser();
    const insert=async(owner:number,name:string,start:string|null,end:string|null,status:string)=>{
      await pool.execute("INSERT INTO Aktivitas (idPengguna,namaAktivitas,waktuMulai,waktuSelesai,status) VALUES (?,?,?,?,?)",[owner,name,start===null?null:utcSql(start),end===null?null:utcSql(end),status]);
    };
    const fixed=new Date("2026-12-09T12:00:00Z"), zone="Asia/Makassar";
    await insert(a,"Previous week crosses midnight","2026-12-06T15:59:59Z","2026-12-06T16:30:00Z","TO DO");
    await insert(a,"Monday start","2026-12-06T16:00:00Z",null,"DONE");
    await insert(a,"Monday cross midnight","2026-12-07T15:30:00Z","2026-12-07T16:30:00Z","TO DO");
    await insert(a,"Tuesday cancelled","2026-12-07T16:00:00Z",null,"CANCELLED");
    await insert(a,"Wednesday future","2026-12-09T13:00:00Z",null,"TO DO");
    await insert(a,"Sunday last second","2026-12-13T15:59:59Z",null,"IN PROGRESS");
    await insert(a,"Next Monday","2026-12-13T16:00:00Z",null,"DONE");
    await insert(a,"Unscheduled",null,null,"DONE");
    await insert(b,"Foreign Monday","2026-12-06T16:00:00Z",null,"DONE");
    const fixedResult=await readSnapshot(db=>readWeeklyRhythm(db,a,zone,fixed));
    assert.equal(fixedResult.weekStart,"2026-12-07");assert.equal(fixedResult.weekEnd,"2026-12-13");
    assert.deepEqual(fixedResult.days[0],{date:"2026-12-07",total:2,completed:1,pending:1,cancelled:0,overdue:1});
    assert.deepEqual(fixedResult.days[1],{date:"2026-12-08",total:1,completed:0,pending:0,cancelled:1,overdue:0});
    assert.deepEqual(fixedResult.days[2],{date:"2026-12-09",total:1,completed:0,pending:1,cancelled:0,overdue:0});
    assert.equal(fixedResult.days[3].total,0);assert.equal(fixedResult.days[6].total,1);
    assert.deepEqual([fixedResult.total,fixedResult.completed,fixedResult.pending,fixedResult.cancelled],[5,1,3,1]);
    // HTTP uses real request time. Compute expected result independently from preview limits.
    const token=await issueAccessToken(a),base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/dashboard/overview`;
    const unauth=await fetch(`${base}?timeZone=${encodeURIComponent(zone)}`);assert.equal(unauth.status,401);
    const res=await fetch(`${base}?timeZone=${encodeURIComponent(zone)}&todayLimit=1&upcomingLimit=1`,{headers:{Authorization:`Bearer ${token}`}});
    assert.equal(res.status,200);const body=await res.json() as any;
    const at=new Date(body.data.generatedAt),expectedWeek=localWeekBounds(zone,at);
    assert.equal(body.data.weeklyRhythm.weekStart,expectedWeek.weekStart);
    assert.equal(body.data.weeklyRhythm.days.length,7);
    assert.deepEqual(body.data.weeklyRhythm,await readSnapshot(db=>readWeeklyRhythm(db,a,zone,at)));
    assert.equal(body.data.weeklyRhythm.total,body.data.weeklyRhythm.completed+body.data.weeklyRhythm.pending+body.data.weeklyRhythm.cancelled);
    assert.ok(body.data.todayActivities.length<=1);assert.ok(body.data.upcomingActivities.length<=1);
  } finally {
    try { for(const uid of users){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[uid]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[uid]);} }
    finally { try { await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())); } finally { await pool.end(); } }
  }
});

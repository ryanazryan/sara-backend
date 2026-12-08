import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { otpDigest, hashPassword } from "../src/services/auth.service.js";
test("verification concurrency, replay without session, account budget and readiness",async()=>{
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if(db[0]?.db!=="sara_migration_test" || process.env.DB_NAME!=="sara_migration_test"){await pool.end();throw new Error("Refusing writes outside test DB");}
  const email=randomUUID()+"@example.test", missing=randomUUID()+"@example.test";
  let uid:number|undefined;
  const server=app.listen(0,"127.0.0.1");
  try{
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const post=async(path:string,body:object)=>{const r=await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,json:await r.json()};};
    assert.equal((await fetch(base+"/ready")).status,200);
    const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar) VALUES (?,?,?,CURRENT_DATE())",["Hardening test",email,await hashPassword("Test12345")]);uid=r.insertId;
    await pool.execute("INSERT INTO email_verification_codes (idPengguna,codeHash,expiresAt,attempts,createdAt) VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE),0,UTC_TIMESTAMP())",[uid,otpDigest(uid,"123456")]);
    const outcomes=await Promise.all([post("/auth/verify-email",{email,code:"123456"}),post("/auth/verify-email",{email,code:"123456"})]);
    assert.deepEqual(outcomes.map(x=>x.status),[200,200]);
    assert.ok(outcomes.every(x=>x.json.success===true && !x.json.data));
    const [codes]=await pool.execute<RowDataPacket[]>("SELECT 1 FROM email_verification_codes WHERE idPengguna=?",[uid]);assert.equal(codes.length,0);
    // No email sends; target nonexistent account, normalization shares budget.
    for(let i=0;i<5;i++) assert.equal((await post("/auth/forgot-password",{email:i%2?missing.toUpperCase():missing})).status,200);
    const limited=await post("/auth/forgot-password",{email:missing});assert.equal(limited.status,429);assert.equal(limited.json.code,"AUTH_RATE_LIMITED");
    assert.equal((await post("/auth/forgot-password",{email:randomUUID()+"@example.test"})).status,200);
    const replay=await post("/auth/verify-email",{email,code:"000000"});assert.equal(replay.status,200);assert.equal(replay.json.data,undefined);
  }finally{try{if(uid!==undefined)await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[uid]);}finally{try{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}finally{await pool.end();}}}
});

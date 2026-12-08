import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

test("authenticated audio endpoint validates raw bytes, exposes safe provider errors and does not create activities",async()=>{
  assert.equal(process.env.DB_NAME,"sara_migration_test");
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if(db[0]?.db!=="sara_migration_test"){await pool.end();throw Error("Refusing non-test database");}
  const oldEnabled=process.env.VOICE_ENABLED, oldKey=process.env.GROQ_API_KEY, original=globalThis.fetch;
  let user:number|undefined, providerCalls=0; const server=app.listen(0,"127.0.0.1");
  try {
    if(!server.listening)await once(server,"listening");
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai/audio/transcribe`;
    const [u]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Voice test",randomUUID()+"@example.test","test-only"]); user=u.insertId;
    const token=await issueAccessToken(user);
    const audio=Buffer.alloc(32044);audio.write("RIFF",0);audio.writeUInt32LE(audio.length-8,4);audio.write("WAVEfmt ",8);audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);audio.writeUInt32LE(16000,24);audio.writeUInt32LE(32000,28);audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);audio.write("data",36);audio.writeUInt32LE(32000,40);
    const call=(body:Buffer,contentType="audio/wav",auth=true)=>original(base,{method:"POST",headers:{"Content-Type":contentType,...(auth?{Authorization:`Bearer ${token}`}:{})},body:Uint8Array.from(body)});
    process.env.VOICE_ENABLED="false";process.env.GROQ_API_KEY="test-only";
    assert.equal((await call(audio,"audio/wav",false)).status,401);
    assert.equal((await call(audio)).status,503);
    process.env.VOICE_ENABLED="true";
    globalThis.fetch=async(input,init)=>{if(input==="https://api.groq.com/openai/v1/audio/transcriptions"){providerCalls++;return Response.json({text:"Belajar besok jam 8 malam"});}return original(input,init);};
    assert.equal((await call(audio,"application/octet-stream")).status,415);
    assert.equal((await call(Buffer.from("invalid"))).status,422);
    assert.equal((await call(Buffer.alloc(2*1024*1024+1))).status,413);
    const ok=await call(audio);assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{success:true,data:{text:"Belajar besok jam 8 malam",language:"id",durationSeconds:1,fitsPlanner:true}});assert.equal(providerCalls,1);
    const [rows]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM Aktivitas WHERE idPengguna=?",[user]);assert.equal(Number(rows[0].total),0);
  }finally{
    globalThis.fetch=original;
    if(oldEnabled===undefined)delete process.env.VOICE_ENABLED;else process.env.VOICE_ENABLED=oldEnabled;
    if(oldKey===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=oldKey;
    try{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}finally{try{if(user!==undefined)await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[user]);}finally{await pool.end();}}
  }
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

// Real Express/MySQL; only the Google HTTP boundary is mocked.
test("LLM HTTP preview, ownership, confirmation, conflict recheck and account budget", async t => {
  if (process.env.DB_NAME !== "sara_migration_test" || !["127.0.0.1", "localhost"].includes(process.env.DB_HOST ?? "")) {
    await pool.end(); throw new Error("Refusing nonlocal regression database");
  }
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") { await pool.end(); throw new Error("Wrong database"); }
  const users: number[] = [];
  const server = app.listen(0, "127.0.0.1");
  const realFetch = globalThis.fetch;
  const oldKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = "mock-integration-key";
  const oldBase = process.env.LLM_BASE_URL; process.env.LLM_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
  const oldModel = process.env.LLM_MODEL; process.env.LLM_MODEL = "gemini-3.5-flash-lite";
  const iso = new Date(Date.now()+72*3600000).toISOString().slice(0,10);
  const future = iso+"T12:00:00Z";
  const valid = { isValidActivityIntent:true, namaAktivitas:"rapat", tanggal:iso, jam:"20:00", reminderRequested:true, missingFields:[], issues:[] };
  let providerMode: "valid" | "fail" | "invent" = "valid", calls = 0;
  const provider = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
  t.mock.method(globalThis,"fetch",async (input: RequestInfo | URL,init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === provider) {
      calls++;
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer mock-integration-key");
      if (providerMode === "fail") return new Response("private-provider-error",{status:401});
      return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify(providerMode === "invent" ? {...valid,tanggal:"2099-01-01"} : valid)}}]});
    }
    assert.ok(url.startsWith("http://127.0.0.1:"), "Unexpected outbound request");
    return realFetch(input,init);
  });
  try {
    await new Promise<void>((resolve,reject)=>{if(server.listening)resolve();else{server.once("listening",resolve);server.once("error",reject);}});
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;
    async function user() {
      const [r] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["NLP QA",`nlp-hardening-${randomUUID()}@example.test`,"test-dummy-hash"]);
      users.push(r.insertId); return {id:r.insertId,token:await issueAccessToken(r.insertId)};
    }
    const a = await user(), b = await user();
    async function call(path:string,token:string,body?:unknown) {
      const r=await fetch(base+path,{method:body===undefined?"GET":"POST",headers:{Authorization:`Bearer ${token}`,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
      return {status:r.status,json:await r.json() as any};
    }
    const parse = (token:string,text=`Ingatkan saya rapat ${iso} pukul 20.00`) => call("/parse",token,{text,timeZone:"Asia/Makassar"});
    const confirm = (id:string,token:string,body:unknown={}) => call(`/interpretations/${id}/confirm`,token,body);
    const count = async (owner:number) => Number((await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM Aktivitas WHERE idPengguna=?",[owner]))[0][0].total);
    providerMode="fail";
    const failed=await parse(a.token); assert.equal(failed.status,503);assert.equal(failed.json.code,"NLP_UNAVAILABLE");assert.ok(!JSON.stringify(failed.json).includes("private-provider-error"));
    providerMode="invent";
    const unclear=await parse(a.token);assert.equal(unclear.status,200);assert.equal(unclear.json.data.state,"NEEDS_CLARIFICATION");assert.equal((await confirm(unclear.json.data.id,a.token)).status,409);
    assert.equal(await count(a.id),0);
    providerMode="valid";
    const first=await parse(a.token), second=await parse(a.token);assert.equal(first.status,200);assert.equal(second.status,200);assert.equal(first.json.data.state,"READY");assert.equal(first.json.data.structuredDraft.waktuMulai,future);assert.equal(await count(a.id),0);
    const id=first.json.data.id, id2=second.json.data.id;
    assert.equal((await call(`/interpretations/${id}`,b.token)).status,404);
    assert.equal((await confirm(id,b.token)).status,404);
    // Two previews made before either confirm; owner lock serializes competing writes.
    const [r1,r2]=await Promise.all([confirm(id,a.token),confirm(id2,a.token)]);
    assert.deepEqual([r1.status,r2.status].sort(),[201,409]);
    const winner=r1.status===201?id:id2, loser=r1.status===409?r1:r2;
    assert.equal(loser.json.code,"SCHEDULE_CONFLICT");assert.equal(await count(a.id),1);
    const replay=await confirm(winner,a.token);assert.equal(replay.status,200);assert.equal(replay.json.replayed,true);
    const next=await parse(a.token);assert.equal(next.status,200);assert.equal(next.json.data.conflicts.length,1);
    assert.equal((await confirm(next.json.data.id,a.token)).status,409);
    // Separate account can use the same time, and confirmation creates exactly one reminder.
    const other=await parse(b.token);assert.equal(other.status,200);assert.equal(other.json.data.conflicts.length,0);
    const created=await confirm(other.json.data.id,b.token);assert.equal(created.status,201);assert.equal(await count(b.id),1);assert.ok(created.json.data.reminder.idReminder);
    const [reminders]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM activity_reminders r JOIN Aktivitas a ON r.idAktivitas=a.idAktivitas WHERE a.idPengguna=?",[a.id]);assert.equal(Number(reminders[0].total),1);
    // A made five parse requests already. Five more are allowed, 11th is blocked before provider.
    for(let i=0;i<5;i++)assert.equal((await parse(a.token)).status,200);
    const before=calls;assert.equal((await parse(a.token)).status,429);assert.equal(calls,before);
  } finally {
    try { for(const id of users){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);} }
    finally {
      try { await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve())); }
      finally { await pool.end(); for(const [key,val] of [["LLM_API_KEY",oldKey],["LLM_BASE_URL",oldBase],["LLM_MODEL",oldModel]] as const){if(val===undefined)delete process.env[key];else process.env[key]=val;} }
    }
  }
});

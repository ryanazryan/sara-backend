import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { RowDataPacket,ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { createSession } from "../src/services/session.service.js";

test("legal HTTP contract, atomic registration record, owner isolation, replay and version rollover",async()=>{
  const [database]=await pool.query<(RowDataPacket&{db:string})[]>("SELECT DATABASE() AS db");
  if(database[0]?.db!=="sara_migration_test"){await pool.end();throw new Error("Refusing writes outside sara_migration_test");}
  const env={LEGAL_CONSENT_MODE:"optional",LEGAL_TERMS_VERSION:"test-1",LEGAL_TERMS_URL:"https://example.test/terms/1",LEGAL_PRIVACY_VERSION:"test-1",LEGAL_PRIVACY_URL:"https://example.test/privacy/1",RESEND_API_KEY:"",DEV_STATIC_OTP:""};
  const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const email=randomUUID()+"@example.test", users:number[]=[];
  const server=app.listen(0,"127.0.0.1");
  try{
    if(!server.listening)await once(server,"listening");
    const base="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api";
    const call=async(method:string,path:string,body?:unknown,token?:string)=>{const r=await fetch(base+path,{method,headers:{...(body===undefined?{}:{"Content-Type":"application/json"}),...(token?{Authorization:"Bearer "+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,json:await r.json()};};
    const consent={acceptedTerms:true,termsVersion:"test-1",acceptedPrivacy:true,privacyVersion:"test-1"};
    assert.equal((await call("GET","/legal")).json.data.terms.version,"test-1");
    assert.equal((await call("GET","/auth/consents")).status,401);
    assert.equal((await call("POST","/auth/consents",consent)).status,401);
    process.env.LEGAL_CONSENT_MODE="required";
    const registration={fullName:"Consent Test",email,password:"Test12345"};
    assert.equal((await call("POST","/auth/register",registration)).status,422);
    assert.equal((await call("POST","/auth/register",{...registration,...consent,termsVersion:"old"})).status,409);
    const [absent]=await pool.execute<RowDataPacket[]>("SELECT idPengguna FROM Pengguna WHERE email=?",[email]);assert.equal(absent.length,0);
    // Resend intentionally disabled: existing registration semantics commit the user and OTP before delivery.
    assert.equal((await call("POST","/auth/register",{...registration,...consent})).status,503);
    const [created]=await pool.execute<(RowDataPacket&{idPengguna:number})[]>("SELECT idPengguna FROM Pengguna WHERE email=?",[email]);assert.equal(created.length,1);const a=created[0].idPengguna;users.push(a);
    const [records]=await pool.execute<RowDataPacket[]>("SELECT documentKind FROM user_legal_consents WHERE idPengguna=?",[a]);assert.equal(records.length,2);
    // Verify only synthetic test account directly in the guarded test DB; no email bypass route.
    await pool.execute("UPDATE Pengguna SET emailVerifiedAt=UTC_TIMESTAMP() WHERE idPengguna=?",[a]);
    const [other]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["Legacy Consent Test",randomUUID()+"@example.test","test-only-hash"]);const b=other.insertId;users.push(b);
    const session=async(uid:number)=>{const [u]=await pool.execute<(RowDataPacket&{authVersion:number})[]>("SELECT authVersion FROM Pengguna WHERE idPengguna=?",[uid]);const s=await createSession(uid,u[0].authVersion,{deviceName:null,platform:"android"});assert.ok(s.kind==="ok");return s.data.token;};
    const ta=await session(a),tb=await session(b);
    const original=(await call("GET","/auth/consents",undefined,ta)).json.data;assert.equal(original.currentAccepted,true);assert.ok(original.terms.acceptedAt);
    assert.equal((await call("GET","/auth/consents",undefined,tb)).json.data.currentAccepted,false);
    const replay=await call("POST","/auth/consents",consent,ta);assert.equal(replay.status,200);assert.deepEqual(replay.json.data,original);
    assert.equal((await call("POST","/auth/consents",{...consent,idPengguna:b},ta)).status,422);
    assert.equal((await call("POST","/auth/consents",consent,tb)).json.data.currentAccepted,true);
    process.env.LEGAL_PRIVACY_VERSION="test-2";process.env.LEGAL_PRIVACY_URL="https://example.test/privacy/2";
    assert.equal((await call("GET","/auth/consents",undefined,ta)).json.data.currentAccepted,false);
    assert.equal((await call("POST","/auth/consents",consent,ta)).status,409);
    const updated=await call("POST","/auth/consents",{...consent,privacyVersion:"test-2"},ta);assert.equal(updated.status,200);assert.equal(updated.json.data.currentAccepted,true);assert.equal(updated.json.data.terms.acceptedAt,original.terms.acceptedAt);
    const [history]=await pool.execute<RowDataPacket[]>("SELECT documentVersion FROM user_legal_consents WHERE idPengguna=?",[a]);assert.equal(history.length,3);
    process.env.LEGAL_PRIVACY_URL="https://example.test/privacy/changed";
    assert.equal((await call("POST","/auth/consents",{...consent,privacyVersion:"test-2"},ta)).status,409);
    process.env.LEGAL_CONSENT_MODE="disabled";
    assert.equal((await call("GET","/legal")).json.data.terms,null);
    assert.equal((await call("POST","/auth/consents",consent,ta)).status,409);
  }finally{
    try{await pool.execute("DELETE FROM Pengguna WHERE email=?",[email]);for(const uid of users)await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[uid]);}
    finally{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await pool.end();}
  }
});

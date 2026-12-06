import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import type {AddressInfo} from "node:net";
import type {ResultSetHeader,RowDataPacket} from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import {issueAccessToken} from "../src/services/auth.service.js";
test("manual history attribution is transactional and owner isolated",async()=>{
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if(db[0].db!=="sara_migration_test"){await pool.end();throw new Error("Refusing non-test database");}
  const ids:number[]=[];const server=app.listen(0,"127.0.0.1");
  try{
    await new Promise<void>((resolve,reject)=>{if(server.listening)return resolve();server.once("listening",resolve);server.once("error",reject);});
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    for(let i=0;i<2;i++){const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["History actor test",`${randomUUID()}@example.test`,"test-dummy"]);ids.push(r.insertId);}
    const a=await issueAccessToken(ids[0]),b=await issueAccessToken(ids[1]);
    const call=async(method:string,path:string,token:string,body?:object)=>{const r=await fetch(base+path,{method,headers:{Authorization:`Bearer ${token}`,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,requestId:r.headers.get("x-request-id"),body:r.status===204?null:await r.json() as any};};
    const create=await call("POST","/aktivitas",a,{namaAktivitas:"Audit activity"});assert.equal(create.status,201);const id=create.body.data.idAktivitas;
    const update=await call("PATCH",`/aktivitas/${id}`,a,{catatan:"note"});assert.equal(update.status,200);
    assert.equal((await call("PATCH",`/aktivitas/${id}`,b,{status:"DONE"})).status,404);
    const status=await call("POST",`/aktivitas/${id}/status`,a,{status:"DONE"});assert.equal(status.status,200);
    const deleted=await call("DELETE",`/aktivitas/${id}`,a);assert.equal(deleted.status,204);
    const history=await call("GET",`/aktivitas/${id}/history`,a);assert.equal(history.status,200);assert.equal(history.body.data.length,4);
    assert.deepEqual(history.body.data.map((x:any)=>x.eventType),["DELETED","UPDATED","UPDATED","CREATED"]);
    assert.deepEqual(history.body.data.map((x:any)=>x.requestId),[deleted.requestId,status.requestId,update.requestId,create.requestId]);
    for(const x of history.body.data){assert.equal(x.actorIdPengguna,ids[0]);assert.equal(x.actorSource,"MANUAL");assert.equal(x.actorReferenceId,null);}
    assert.equal((await call("GET",`/aktivitas/${id}/history`,b)).status,404);
  }finally{await new Promise<void>(r=>server.close(()=>r()));try{for(const id of ids){await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?",[id]);await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?",[id]);}}finally{await pool.end();}}
});

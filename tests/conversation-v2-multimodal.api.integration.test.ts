import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { jpeg } from "./multimodal.fixtures.js";

test("V2 raw JPG upload, attachment-only and caption, immutable OCR review, follow-up context, expiry, isolation and explicit save", async()=>{
  assert.equal(process.env.DB_NAME,"sara_migration_test");
  const [db]=await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if(db[0]?.db!=="sara_migration_test"){await pool.end();throw Error("Refusing non-test database");}
  const keys=["CONVERSATION_V2_ENABLED","MULTIMODAL_ENABLED","LLM_API_KEY","LLM_BASE_URL","LLM_MODEL"] as const;
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{CONVERSATION_V2_ENABLED:"true",MULTIMODAL_ENABLED:"true",LLM_API_KEY:"mock-only",LLM_BASE_URL:"https://generativelanguage.googleapis.com/v1beta/openai",LLM_MODEL:"gemini-3.5-flash-lite"});
  const real=globalThis.fetch,users:number[]=[];
  const extracted="Agenda Januari: Rapat persiapan";
  const reviewed="Agenda Januari: Rapat persiapan di ruang A";
  const future=new Date(Date.now()+7*86400000).toISOString();
  const long="Buat daftar agenda. "+"Rapat persiapan dan sosialisasi; ".repeat(35);
  let ocrMode:"ok"|"empty"="ok",modelCalls=0;
  globalThis.fetch=async(input,init)=>{
    const url=String(input);
    if(url.endsWith(":generateContent")){
      const data=JSON.parse(String(init?.body));assert.equal(data.contents[0].parts[1].inlineData.mimeType,"image/jpeg");assert.equal(data.contents[0].parts[1].inlineData.data,jpeg.toString("base64"));
      return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({extractedText:ocrMode==="ok"?extracted:""})}]}}]});
    }
    if(!url.endsWith("/chat/completions"))return real(input,init);
    modelCalls++;
    const ctx=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    let result:Record<string,unknown>;
    if(ctx.text==="") {assert.equal(ctx.attachments[0].text,extracted);result={intent:"clarify",reply:"Apakah semua agenda ingin dijadwalkan?"};}
    else if(ctx.text==="Iya"){assert.equal(ctx.attachments[0].text,extracted);result={intent:"create",reply:"Tinjau agenda",newDraft:{namaAktivitas:"Rapat persiapan",waktuMulai:future}};}
    else if(ctx.text==="Jam 5 sore"){assert.equal(ctx.attachments[0].text,reviewed);result={intent:"clarify",reply:"Tanggal berapa?"};}
    else if(ctx.text==="Tanggal 20 Januari"){assert.equal(ctx.attachments[0].text,reviewed);result={intent:"clarify",reply:"Pastikan tahun berapa?"};}
    else if(ctx.text==="2028"){assert.equal(ctx.attachmentContextUnavailable,true);assert.deepEqual(ctx.attachments,[]);result={intent:"clarify",reply:"Mohon unggah ulang lampiran"};}
    else if(ctx.text===long.trim()){result={intent:"batch",reply:"Dua agenda",newDrafts:[{namaAktivitas:"Rapat",waktuMulai:future},{namaAktivitas:"Sosialisasi",waktuMulai:new Date(Date.parse(future)+3600000).toISOString()}]};}
    else if(ctx.text==="gak"){result={intent:"chat",reply:"Baik, belum disimpan."};}
    else throw Error("Unexpected test model call");
    return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify(result)}}]});
  };
  const server=app.listen(0,"127.0.0.1");
  try{
    if(!server.listening)await once(server,"listening");
    const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v2/ai`;
    for(let i=0;i<2;i++){const [r]=await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",["V2 media test",`${randomUUID()}@example.test`,"test-dummy"]);users.push(r.insertId);}
    const a=await issueAccessToken(users[0]),b=await issueAccessToken(users[1]);
    const upload=(body:Buffer)=>real(base+"/attachments",{method:"POST",headers:{Authorization:`Bearer ${a}`,"Content-Type":"image/jpeg"},body:Uint8Array.from(body)});
    const call=async(token:string,body:object)=>{const r=await real(base+"/conversation",{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
    const msg=(conversationId:string|null,fields:object)=>({conversationId,clientTurnId:randomUUID(),action:"message",timeZone:"Asia/Makassar",...fields});
    const count=async()=>{const [rows]=await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM Aktivitas WHERE idPengguna=?",[users[0]]);return Number(rows[0].n);};
    let result=await upload(Buffer.from("bad jpg"));assert.equal(result.status,422);assert.equal((await result.json()).code,"MEDIA_INVALID");
    ocrMode="empty";result=await upload(jpeg);assert.equal(result.status,422);assert.equal((await result.json()).code,"MEDIA_EMPTY");
    ocrMode="ok";result=await upload(jpeg);assert.equal(result.status,201);const attachment=(await result.json()).data;assert.equal(attachment.extractedText,extracted);assert.equal(attachment.requiresReview,true);
    const id=attachment.attachmentId;
    assert.equal((await call(b,msg(null,{attachmentIds:[id]}))).status,404);
    const start=await call(a,msg(null,{attachmentIds:[id]}));assert.equal(start.status,200,JSON.stringify(start.body));assert.equal(start.body.data.status,"needs_clarification");const thread=start.body.data.conversationId;
    const follow=await call(a,msg(thread,{text:"Iya"}));assert.equal(follow.status,200,JSON.stringify(follow.body));assert.equal(follow.body.data.status,"draft_ready");
    const before=modelCalls,ack=await call(a,msg(thread,{text:"Iya"}));assert.equal(ack.status,200,JSON.stringify(ack.body));assert.equal(ack.body.data.status,"awaiting_confirmation");assert.equal(modelCalls,before);assert.equal(await count(),0);
    const declined=await call(a,msg(thread,{text:"gak"}));assert.equal(declined.status,200);assert.equal(modelCalls,before+1);assert.equal(await count(),0);
    const withCaption=msg(null,{text:"Jam 5 sore",attachmentIds:[id],attachmentReviews:[{attachmentId:id,extractedText:reviewed}]});
    const edited=await call(a,withCaption);assert.equal(edited.status,200,JSON.stringify(edited.body));assert.equal(edited.body.data.status,"needs_clarification");const editedThread=edited.body.data.conversationId;
    const repeat=await call(a,withCaption);assert.equal(repeat.body.data.replayed,true);
    const [rows]=await pool.execute<RowDataPacket[]>("SELECT idAttachment,extractedText,expiresAt FROM ai_conversation_v2_attachments WHERE idPengguna=? ORDER BY createdAt",[users[0]]);assert.equal(rows.length,2);assert.equal(rows[0].extractedText,extracted);assert.equal(rows[1].extractedText,reviewed);assert.deepEqual(rows[0].expiresAt,rows[1].expiresAt);
    const next=await call(a,msg(editedThread,{text:"Tanggal 20 Januari"}));assert.equal(next.status,200,JSON.stringify(next.body));
    await pool.execute("UPDATE ai_conversation_v2_attachments SET expiresAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE idAttachment=?",[rows[1].idAttachment]);
    const expired=await call(a,msg(editedThread,{text:"2028"}));assert.equal(expired.status,200,JSON.stringify(expired.body));assert.equal(expired.body.data.status,"needs_clarification");
    const batch=await call(a,msg(null,{text:long}));assert.equal(batch.status,200,JSON.stringify(batch.body));assert.equal(batch.body.data.items.length,2);
    assert.equal(await count(),0);
    const confirm=await call(a,{conversationId:thread,action:"confirm",clientTurnId:randomUUID(),confirmation:{draftVersion:follow.body.data.draft.version}});assert.equal(confirm.status,200,JSON.stringify(confirm.body));assert.equal(await count(),1);
  }finally{
    globalThis.fetch=real;for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
    try{await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}finally{try{for (const uid of users) {
  await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [uid]);
  await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [uid]);
}}finally{await pool.end();}}
  }
});

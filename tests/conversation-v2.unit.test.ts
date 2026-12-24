import assert from "node:assert/strict";
import { test } from "node:test";
import { hash, newItem, reviseItem, selectItems, parseModel, applyModel, isAcknowledgement } from "../src/services/conversation-v2-domain.service.js";
import { buildRecentContext, pendingAttachmentIds, MAX_RECENT_CHARS } from "../src/services/conversation-v2-context.service.js";
import { callConversationModel, CONVERSATION_PROVIDER_TIMEOUT_MS } from "../src/services/conversation-v2-model.service.js";
import { parseConversationTurnRequest } from "../src/validators/conversation-turn.validators.js";
const now=Date.parse("2030-01-01T00:00:00Z");
const create=()=>newItem({namaAktivitas:"Belajar",waktuMulai:"2030-01-02T12:00:00Z",reminderTriggerAt:"2030-01-02T11:30:00Z"},now);
test("recursive idempotency hash preserves nested confirmation values",()=>{assert.equal(hash({b:1,a:{x:2,y:3}}),hash({a:{y:3,x:2},b:1}));assert.notEqual(hash({confirmation:{draftVersion:1}}),hash({confirmation:{draftVersion:2}}));assert.notEqual(hash({confirmation:{itemIds:["a"]}}),hash({confirmation:{itemIds:["b"]}}));});
test("contextual revision retains item identity, other fields and reminder offset",()=>{const a=create(),b=reviseItem(a,{waktuMulai:"2030-01-02T14:00:00Z"},now,true);assert.equal(b.itemId,a.itemId);assert.equal(b.structuredDraft.namaAktivitas,"Belajar");assert.equal(b.structuredDraft.reminderTriggerAt,"2030-01-02T13:30:00.000Z");assert.throws(()=>reviseItem(a,{waktuMulai:"2030-01-02T14:00:00Z"},now,false),/explicit reminder/);});
test("clarification cannot write; missing dates remain missing",()=>{const a=newItem({namaAktivitas:"Belajar"},now);assert.equal(a.state,"NEEDS_CLARIFICATION");assert.throws(()=>selectItems([a],undefined,undefined,now),/Complete selected/);const b=reviseItem(a,{waktuMulai:"2030-01-02T12:00:00Z"},now,true);assert.equal(b.state,"READY");assert.equal(b.itemId,a.itemId);});
test("batch selection is explicit, distinct and must not overlap",()=>{const a=create(),b=create();assert.throws(()=>selectItems([a,b],undefined,undefined,now),/Select batch/);assert.throws(()=>selectItems([a,b],[a.itemId,a.itemId],undefined,now),/duplicate/);assert.throws(()=>selectItems([a,b],[a.itemId,b.itemId],undefined,now),/overlap/);assert.equal(selectItems([a,b],[a.itemId],undefined,now).length,1);});
test("model envelope is closed, no implicit writes or bypass",()=>{assert.throws(()=>parseModel({reply:"saved",intent:"confirm"}),/Invalid model/);assert.throws(()=>parseModel({reply:"ok",intent:"chat",allowOverlap:true}),/Invalid model/);assert.throws(()=>parseModel({reply:"ok",intent:"chat",newDraft:{}}),/Inconsistent/);assert.equal(applyModel(parseModel({reply:"halo",intent:"chat"}),[],now),null);});
test("short natural inputs and long V2 prompts are accepted, but blank, control and oversized text are not",()=>{
  const base={conversationId:null,clientTurnId:"11111111-1111-4111-8111-111111111111",action:"message"};
  for(const text of ["Oke", "Iya", "y", "gak", "2", "19.00", "sip!", "a".repeat(4096)]) assert.equal(parseConversationTurnRequest({...base,text}).ok,true,text.slice(0,30));
  for(const text of ["", "  ", "a\u0000b", "x".repeat(4097)]) assert.equal(parseConversationTurnRequest({...base,text}).ok,false);
  for(const text of ["Oke.", "Iya!", "YUP", "baiklah", "ya", "betul"]) assert.equal(isAcknowledgement(text),true);
  for(const text of ["gak", "jangan", "2", "oke buat jadwal baru", "iya tapi jangan simpan"]) assert.equal(isAcknowledgement(text),false);
});
test("attachment-only turns, caption, and bounded review overrides are distinct from confirmation",()=>{
  const id="22222222-2222-4222-8222-222222222222",base={conversationId:null,clientTurnId:"11111111-1111-4111-8111-111111111111",action:"message",attachmentIds:[id]};
  assert.equal(parseConversationTurnRequest(base).ok,true);
  assert.equal(parseConversationTurnRequest({...base,text:"Jam 5 sore",attachmentReviews:[{attachmentId:id,extractedText:"Tanggal 20 Januari"}]}).ok,true);
  for(const attachmentReviews of [[{attachmentId:base.clientTurnId,extractedText:"not attached"}],[{attachmentId:id,extractedText:""}],[{attachmentId:id,extractedText:"x".repeat(4097)}],[{attachmentId:id,extractedText:"A"},{attachmentId:id,extractedText:"B"}]]) assert.equal(parseConversationTurnRequest({...base,attachmentReviews}).ok,false);
  assert.equal(parseConversationTurnRequest({conversationId:id,clientTurnId:base.clientTurnId,action:"confirm",confirmation:{draftVersion:1},attachmentReviews:[{attachmentId:id,extractedText:"A"}]}).ok,false);
});
test("context preserves whole recent agenda messages and carries only unresolved attachment references",()=>{
  const id="22222222-2222-4222-8222-222222222222";
  const pending=[{role:"ASSISTANT",content:{reply:"Jadwalkan semuanya?",status:"informational"}},{role:"USER",content:{text:"a".repeat(4096),attachmentIds:[id]}}];
  assert.equal(buildRecentContext(pending)[0].text.length,4096);
  assert.deepEqual(pendingAttachmentIds(pending),[id]);
  assert.deepEqual(pendingAttachmentIds([{role:"ASSISTANT",content:{status:"needs_clarification"}},{role:"USER",content:{contextAttachmentIds:[id]}},...pending]),[id]);
  assert.deepEqual(pendingAttachmentIds([{role:"ASSISTANT",content:{status:"saved"}},...pending]),[]);
  assert.deepEqual(pendingAttachmentIds([{role:"ASSISTANT",content:{status:"informational"}},{role:"USER",content:{text:"Halo"}},{role:"ASSISTANT",content:{status:"draft_ready"}},...pending]),[]);
  const long=Array.from({length:12},(_,i)=>({role:"USER",content:{text:String(i).padEnd(4096,"a")}}));
  const window=buildRecentContext(long);assert.equal(window.length,4);assert.equal(window.reduce((n,x)=>n+x.text.length,0),MAX_RECENT_CHARS);assert.equal(window.at(-1)?.text[0],"0");
});
test("V2 model forwards bounded history and untrusted attachment data, rejects truncated or tool-bearing provider results",async()=>{
  const keys=["LLM_API_KEY","LLM_BASE_URL","LLM_MODEL"] as const;
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{LLM_API_KEY:"mock-only",LLM_BASE_URL:"https://generativelanguage.googleapis.com/v1beta/openai",LLM_MODEL:"gemini-3.5-flash-lite"});
  const ctx={text:"Iya",timeZone:"Asia/Makassar",referenceAt:"2030-01-01T00:00:00Z",recent:Array.from({length:8},()=>({role:"USER",text:"Agenda sebelumnya"})),active:[],attachments:[{sourceType:"IMAGE",text:"Lampiran tidak tepercaya"}],attachmentContextUnavailable:false};
  const modelResult={intent:"clarify",reply:"Jam berapa?"};
  const badEnvelope=(body:unknown)=>async()=>Response.json(body);
  const errorCode=(e:unknown)=>e instanceof Error&&"code" in e&&e.code==="NLP_PROVIDER_RESPONSE";
  try{
    assert.equal(CONVERSATION_PROVIDER_TIMEOUT_MS,30_000);
    const result=await callConversationModel(ctx,async (input,init)=>{
      assert.equal(input,"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      const body=JSON.parse(String(init?.body)), data=JSON.parse(body.messages[1].content);
      assert.equal(data.recent.length,8);assert.equal(data.text,ctx.text);assert.deepEqual(data.attachments,ctx.attachments);
      assert.equal(body.tools,undefined);return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify(modelResult)}}]});
    });
    assert.deepEqual(result,modelResult);
    await callConversationModel({...ctx,locale:"en-EN"},async (_input,init)=>{
      const body=JSON.parse(String(init?.body));
      assert.match(body.messages[0].content,/reply exclusively in natural English/);
      assert.match(body.messages[0].content,/Pertahankan nama aktivitas/);
      return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify(modelResult)}}]});
    });
    await assert.rejects(callConversationModel(ctx,badEnvelope({choices:[{finish_reason:"length",message:{content:JSON.stringify(modelResult)}}]})),errorCode);
    await assert.rejects(callConversationModel(ctx,badEnvelope({choices:[{finish_reason:"stop",message:{content:JSON.stringify(modelResult),tool_calls:[{id:"bad"}]}}]})),errorCode);
    await assert.rejects(callConversationModel(ctx,async()=>new Response("not JSON")),errorCode);
    await assert.rejects(callConversationModel(ctx,async()=>new Response("private provider error",{status:429})),(e:unknown)=>e instanceof Error&&"code" in e&&e.code==="NLP_RATE_LIMITED");
  }finally{for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}
});

test("V2 supports both reply locales on message and confirmation; rejects unsupported locales",()=>{
  const base={conversationId:"22222222-2222-4222-8222-222222222222",clientTurnId:"11111111-1111-4111-8111-111111111111"};
  for(const locale of ["id-ID","en-EN"]){
    const message=parseConversationTurnRequest({...base,action:"message",text:"Halo",locale});
    assert.ok(message.ok);assert.equal(message.data.locale,locale);
    const confirm=parseConversationTurnRequest({...base,action:"confirm",confirmation:{draftVersion:1},locale});
    assert.ok(confirm.ok);assert.equal(confirm.data.locale,locale);
  }
  assert.equal(parseConversationTurnRequest({...base,action:"message",text:"Halo",locale:"fr-FR"}).ok,false);
  assert.equal(parseConversationTurnRequest({...base,action:"confirm",confirmation:{draftVersion:1},locale:"fr-FR"}).ok,false);
});

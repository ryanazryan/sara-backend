import assert from "node:assert/strict";
import { test } from "node:test";
import { BatchConfirmationError, confirmationHash, prepareSelection, internalConflicts, ensureNoInternalConflicts } from "../src/services/nlp-batch-confirm.service.js";
import type { BatchDraftItem } from "../src/services/nlp-batch.service.js";
const A="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",B="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const now=Date.parse("2026-12-09T00:00:00Z"),start="2026-12-10T00:00:00Z",next="2026-12-10T00:15:00Z";
const item=(id:string,time:string|null=start):BatchDraftItem=>({itemId:id,sourceText:"test",state:"READY",missingFields:[],issues:[],structuredDraft:{namaAktivitas:"Test",waktuMulai:time,reminderTriggerAt:null,idKegiatan:null}});
const select=(...ids:string[])=>({items:ids.map(itemId=>({itemId,overrides:{}}))});
const isError=(status:number,code:string)=>(e:unknown)=>e instanceof BatchConfirmationError&&e.status===status&&e.code===code;
test("canonical hash ignores selection order and override key order",()=>{
  const a={items:[{itemId:A,overrides:{namaAktivitas:"A",idKegiatan:2}},{itemId:B,overrides:{}}]};
  const b={items:[{itemId:B,overrides:{}},{itemId:A.toUpperCase(),overrides:{idKegiatan:2,namaAktivitas:"A"}}]};
  assert.equal(confirmationHash(a),confirmationHash(b));
  assert.notEqual(confirmationHash(a),confirmationHash(select(A,B)));
  assert.notEqual(confirmationHash(select(A)),confirmationHash(select(B)));
});
test("only selected items are returned without mutating stored drafts",()=>{
  const drafts=[item(A),item(B,next)], before=JSON.stringify(drafts);
  const result=prepareSelection(drafts,{items:[{itemId:B,overrides:{namaAktivitas:"Edited",idKegiatan:3}}]},now);
  assert.equal(result.length,1);assert.equal(result[0].itemId,B);assert.equal(result[0].structuredDraft.namaAktivitas,"Edited");assert.equal(result[0].structuredDraft.idKegiatan,3);assert.equal(JSON.stringify(drafts),before);
});
test("rejects unknown or duplicate selection",()=>{
  assert.throws(()=>prepareSelection([item(A)],select(B),now),isError(422,"INVALID_SELECTION"));
  assert.throws(()=>prepareSelection([item(A)],select(A,A),now),isError(422,"INVALID_SELECTION"));
  assert.throws(()=>prepareSelection([item(A)],select(),now),isError(422,"INVALID_SELECTION"));
});
test("ambiguous draft requires explicit corrections, not just a selection",()=>{
  const draft=item(A,null);draft.state="NEEDS_CLARIFICATION";draft.missingFields=["tanggal","waktuMulai"];
  assert.throws(()=>prepareSelection([draft],select(A),now),isError(409,"DRAFT_NOT_READY"));
  assert.throws(()=>prepareSelection([draft],{items:[{itemId:A,overrides:{waktuMulai:start}}]},now),isError(422,"INVALID_REVISION"));
  assert.throws(()=>prepareSelection([draft],{items:[{itemId:A,overrides:{waktuMulai:null,reminderTriggerAt:null}}]},now),isError(409,"DRAFT_NOT_READY"));
  assert.equal(prepareSelection([draft],{items:[{itemId:A,overrides:{waktuMulai:start,reminderTriggerAt:null}}]},now)[0].structuredDraft.waktuMulai,start);
});
test("rejects past start or inconsistent reminder and requires explicit reminder edit",()=>{
  const draft=item(A);draft.structuredDraft.reminderTriggerAt=start;
  assert.throws(()=>prepareSelection([draft],select(A),Date.parse(start)),isError(422,"INVALID_REVISION"));
  assert.throws(()=>prepareSelection([draft],{items:[{itemId:A,overrides:{waktuMulai:next}}]},now),isError(422,"INVALID_REVISION"));
  assert.throws(()=>prepareSelection([draft],{items:[{itemId:A,overrides:{reminderTriggerAt:next}}]},now),isError(422,"INVALID_REVISION"));
});
test("detects symmetric internal conflicts using default 15 minute duration",()=>{
  const drafts=[item(A),item(B,"2026-12-10T00:14:59Z")],selected=prepareSelection(drafts,select(A,B),now);
  assert.deepEqual(internalConflicts(selected),{[A]:[B],[B]:[A]});
  assert.throws(()=>ensureNoInternalConflicts(selected),isError(409,"BATCH_INTERNAL_CONFLICT"));
});
test("adjacent intervals and unscheduled tasks do not conflict",()=>{
  for(const second of [next,null]){const selected=prepareSelection([item(A),item(B,second)],select(A,B),now);assert.deepEqual(internalConflicts(selected),{[A]:[],[B]:[]});ensureNoInternalConflicts(selected);}
});
test("unselected conflict does not prevent saving a valid subset; overrides recheck overlap",()=>{
  const drafts=[item(A),item(B)];ensureNoInternalConflicts(prepareSelection(drafts,select(A),now));
  ensureNoInternalConflicts(prepareSelection(drafts,{items:[{itemId:A,overrides:{}},{itemId:B,overrides:{waktuMulai:next}}]},now));
});

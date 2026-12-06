import assert from "node:assert/strict";
import {test} from "node:test";
import {reviseDraft,pointConflicts,suggestConflictOptions} from "../src/services/conversation-draft.service.js";
const now=Date.parse("2030-01-01T00:00:00Z"),start="2030-01-01T10:00:00Z",reminder="2030-01-01T09:30:00Z";
const draft={namaAktivitas:"Meeting",waktuMulai:null,reminderTriggerAt:null,idKegiatan:null};
test("clarification requires explicit scheduling/reminder values and preserves unrelated fields",()=>{
  assert.throws(()=>reviseDraft(draft,["tanggal","waktuMulai"],{waktuMulai:start},now));
  const partial=reviseDraft(draft,["tanggal","waktuMulai"],{catatan:"A"},now);assert.equal(partial.state,"NEEDS_CLARIFICATION");
  const complete=reviseDraft(partial.structuredDraft,partial.missingFields,{waktuMulai:start,reminderTriggerAt:reminder},now);
  assert.equal(complete.state,"READY");assert.equal(complete.structuredDraft.catatan,"A");assert.equal(complete.structuredDraft.namaAktivitas,"Meeting");
  assert.throws(()=>reviseDraft(complete.structuredDraft,[],{waktuMulai:"2030-01-01T11:00:00Z"},now));
  assert.throws(()=>reviseDraft(complete.structuredDraft,[],{reminderTriggerAt:"2030-01-01T12:00:00Z"},now));
  assert.throws(()=>reviseDraft(complete.structuredDraft,[],{waktuMulai:"2029-01-01T10:00:00Z",reminderTriggerAt:null},now));
});
test("conflict options skip intervals and points, preserve reminder lead time",()=>{
  const rows=[{idAktivitas:1,namaAktivitas:"A",waktuMulai:start,waktuSelesai:"2030-01-01T11:00:00Z",status:"TO DO"},{idAktivitas:2,namaAktivitas:"B",waktuMulai:"2030-01-01T11:00:00Z",waktuSelesai:null,status:"TO DO"},{idAktivitas:3,namaAktivitas:"C",waktuMulai:"2030-01-01T11:30:00Z",waktuSelesai:null,status:"CANCELLED"}];
  assert.equal(pointConflicts(rows,Date.parse(start)).length,1);assert.equal(pointConflicts(rows,Date.parse("2030-01-01T11:00:00Z"))[0].idAktivitas,2);
  const options=suggestConflictOptions(rows,start,reminder,now);assert.equal(options.length,5);assert.deepEqual(options[0],{waktuMulai:"2030-01-01T11:30:00Z",reminderTriggerAt:"2030-01-01T11:00:00Z"});
});

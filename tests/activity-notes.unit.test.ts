import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAktivitas } from "../src/validators/activity.validators.js";
import { parseActivityCreate } from "../src/validators/activity-create.validators.js";
import { parseConfirmRequest, parseNlpRequest } from "../src/validators/nlp.validators.js";

test("notes are optional, bounded, nullable and trim correctly", () => {
  const checked = parseAktivitas({catatan:"  Catatan\nbaris kedua  "},true);
  assert.deepEqual(checked,{ok:true,data:{catatan:"Catatan\nbaris kedua"}});
  assert.deepEqual(parseAktivitas({catatan:" "},true),{ok:true,data:{catatan:null}});
  assert.equal(parseAktivitas({catatan:"x".repeat(5001)},true).ok,false);
  assert.equal(parseAktivitas({catatan:123},true).ok,false);
  assert.equal(parseAktivitas({reminder:null},true).ok,false);
  assert.deepEqual(parseConfirmRequest({overrides:{catatan:null}}),{ok:true,data:{overrides:{catatan:null}}});
  assert.equal(parseConfirmRequest({overrides:{catatan:[]}}).ok,false);
  assert.equal(parseNlpRequest({text:"buat aktivitas belajar",timeZone:"Asia/Jakarta",catatan:"materi graph"}).ok,true);
});
test("inline reminder validates ownership fields, time and expiry before writes",()=>{
  const start=new Date(Date.now()+3600000).toISOString();
  const triggerAt=new Date(Date.now()+1800000).toISOString();
  const body={namaAktivitas:"Belajar",waktuMulai:start};
  assert.equal(parseActivityCreate({...body,reminder:{triggerAt}}).ok,true);
  assert.equal(parseActivityCreate({...body,reminder:null}).ok,true);
  assert.equal(parseActivityCreate({...body,reminder:{triggerAt,idPengguna:1}}).ok,false);
  assert.equal(parseActivityCreate({...body,reminder:{triggerAt:start,expiresAt:triggerAt}}).ok,false);
  assert.equal(parseActivityCreate({...body,reminder:{triggerAt:new Date(Date.now()-3600000).toISOString()}}).ok,false);
  assert.equal(parseActivityCreate({...body,reminder:{triggerAt:new Date(Date.now()+7200000).toISOString()}}).ok,false);
  assert.equal(parseActivityCreate({namaAktivitas:"Belajar",reminder:{triggerAt}}).ok,false);
});

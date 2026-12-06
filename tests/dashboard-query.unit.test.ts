import assert from "node:assert/strict";
import { test } from "node:test";
import { localDayBounds } from "../src/services/dashboard-time.service.js";
import { activityWhere,parseActivitySearch,parseDashboardQuery,parseInboxId,parseInboxQuery } from "../src/validators/dashboard.validators.js";

test("dashboard uses local calendar boundaries including 23/25-hour DST days",()=>{
  assert.deepEqual(localDayBounds("Asia/Makassar",new Date("2026-12-06T17:00:00Z")),{date:"2026-12-07",from:"2026-12-06T16:00:00Z",to:"2026-12-07T16:00:00Z"});
  assert.deepEqual(localDayBounds("Asia/Jakarta",new Date("2026-12-06T16:59:59Z")),{date:"2026-12-06",from:"2026-12-05T17:00:00Z",to:"2026-12-06T17:00:00Z"});
  for(const [date,hours] of [["2026-03-08",23],["2026-11-01",25]] as const){const b=localDayBounds("America/New_York",new Date(`${date}T12:00:00Z`));assert.equal((Date.parse(b.to)-Date.parse(b.from))/3600000,hours);}
  assert.equal(localDayBounds("Asia/Kathmandu",new Date("2026-12-06T12:00:00Z")).from,"2026-12-05T18:15:00Z");
});
test("search validates allowlisted sorting and binds literal wildcard characters",()=>{
  const p=parseActivitySearch({q:"100%_!",status:"TO DO",idKegiatan:"null",sort:"nameAsc",limit:"10"});
  assert.ok(p.ok);const w=activityWhere(42,p.data);assert.equal(w.sql,"a.idPengguna = ? AND a.namaAktivitas LIKE ? ESCAPE '!' AND a.status = ? AND a.idKegiatan IS NULL");assert.deepEqual(w.params,[42,"%100!%!_!!%","TO DO"]);
  for(const invalid of [{sort:"a.idAktivitas; DROP TABLE Aktivitas"},{sort:"__proto__"},{idPengguna:"2"},{q:["a","b"]},{from:"2026-12-01T00:00:00Z"},{idKegiatan:"0"},{limit:"101"}])assert.equal(parseActivitySearch(invalid).ok,false);
  const defaults=parseActivitySearch({});assert.ok(defaults.ok);assert.deepEqual(defaults.data,{limit:20,offset:0,sort:"newest"});
});
test("dashboard and inbox reject invalid query and unsafe numeric IDs",()=>{
  assert.equal(parseDashboardQuery({timeZone:"Asia/Makassar"}).ok,true);
  for(const invalid of [{},{timeZone:"bad"},{timeZone:"Asia/Jakarta",todayLimit:"101"},{timeZone:"Asia/Jakarta",upcomingLimit:"0"},{timeZone:["Asia/Jakarta"]}])assert.equal(parseDashboardQuery(invalid).ok,false);
  assert.equal(parseInboxQuery({read:"unread"}).ok,true);assert.equal(parseInboxQuery({read:"other"}).ok,false);
  assert.equal(parseInboxId("18446744073709551615"),"18446744073709551615");for(const invalid of ["18446744073709551616","01","0","-1","1e3",1])assert.equal(parseInboxId(invalid),null);
});

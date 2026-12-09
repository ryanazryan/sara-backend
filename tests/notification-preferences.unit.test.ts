import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_NOTIFICATION_PREFERENCES as defaults, parsePreferencesPatch, mergePreferences, type NotificationPreferences } from "../src/validators/notification-preferences.validators.js";
import { evaluateNotificationPreferences as evaluate, decodePreferences } from "../src/services/notification-preferences.policy.js";
const base = (patch: Partial<NotificationPreferences> = {}): NotificationPreferences => ({...defaults,...patch});
const quiet = (patch: Partial<NotificationPreferences> = {}) => base({quietHoursEnabled:true,timeZone:"Asia/Makassar",...patch});
const at = (v:string) => new Date(v);
const check = (p:NotificationPreferences,v:string,action:string) => assert.equal(evaluate(p,at(v)).action,action,v);
test("accepts partial strict booleans, HH:mm and IANA timezone",()=>{
  assert.deepEqual(parsePreferencesPatch({pushEnabled:false}),{ok:true,data:{pushEnabled:false}});
  assert.equal(parsePreferencesPatch({quietHoursStart:"00:00",quietHoursEnd:"23:59",timeZone:"Asia/Jakarta"}).ok,true);
  for(const timeZone of ["UTC","Asia/Makassar","America/New_York","Australia/Lord_Howe","Etc/GMT+5",null]) assert.equal(parsePreferencesPatch({timeZone}).ok,true);
});
test("rejects unknown fields, empty objects and coercion",()=>{
  for(const body of [null,[],{}, {idPengguna:1},{pushEnabled:1},{pushEnabled:"true"},{activityRemindersEnabled:null},{quietHoursEnabled:0},JSON.parse('{"__proto__":{}}')]) assert.equal(parsePreferencesPatch(body).ok,false);
});
test("rejects invalid time strings and zones",()=>{
  for(const quietHoursStart of ["24:00","22:60","2:00","22:00:00"," 22:00","-01:00",null,123]) assert.equal(parsePreferencesPatch({quietHoursStart}).ok,false);
  for(const timeZone of ["Mars/Olympus","+07:00"," UTC","Asia/Jakarta ","",3,"x".repeat(81)]) assert.equal(parsePreferencesPatch({timeZone}).ok,false);
});
test("validates combined patch and preserves omitted fields",()=>{
  const p=quiet();assert.equal(mergePreferences(base(),{quietHoursEnabled:true}).ok,false);
  assert.equal(mergePreferences(p,{timeZone:null}).ok,false);
  assert.equal(mergePreferences(p,{quietHoursEnd:"22:00"}).ok,false);
  assert.equal(mergePreferences(p,{quietHoursEnabled:false,timeZone:null}).ok,true);
  assert.deepEqual(mergePreferences(p,{pushEnabled:false}),{ok:true,data:{...p,pushEnabled:false}});
  assert.equal(defaults.pushEnabled,true);
});
test("missing stored preference defaults to allowed; corrupt row fails closed",()=>{
  const missing={preferenceOwner:null,pushEnabled:null,activityRemindersEnabled:null,quietHoursEnabled:null,quietHoursStart:null,quietHoursEnd:null,timeZone:null};
  assert.deepEqual(decodePreferences(missing),defaults);
  assert.equal(decodePreferences({...missing,preferenceOwner:2}),null);
  check(base(),"2026-12-09T15:00:00Z","ALLOW");
  assert.equal(evaluate(quiet({timeZone:"Invalid/Zone"}),new Date()).action,"SKIP");
});
test("disabled master and reminder switches take priority over quiet hours",()=>{
  const now=at("2026-12-09T15:00:00Z");
  assert.deepEqual(evaluate(quiet({pushEnabled:false,activityRemindersEnabled:false}),now),{action:"SKIP",code:"PUSH_DISABLED"});
  assert.deepEqual(evaluate(quiet({activityRemindersEnabled:false}),now),{action:"SKIP",code:"ACTIVITY_REMINDERS_DISABLED"});
});
test("cross-midnight WITA uses half-open boundaries",()=>{
  const p=quiet(); for(const [time,action] of [["2026-12-09T13:59:59Z","ALLOW"],["2026-12-09T14:00:00Z","DEFER"],["2026-12-09T16:00:00Z","DEFER"],["2026-12-09T22:59:59Z","DEFER"],["2026-12-09T23:00:00Z","ALLOW"]])check(p,time,action);
});
test("same-day and minute-level intervals honor local timezone",()=>{
  const p=quiet({timeZone:"Asia/Jakarta",quietHoursStart:"09:15",quietHoursEnd:"10:30"});
  check(p,"2026-12-09T02:14:59Z","ALLOW");check(p,"2026-12-09T02:15:00Z","DEFER");check(p,"2026-12-09T03:30:00Z","ALLOW");
});
test("DST spring-forward evaluates real wall-clock time",()=>{
  const p=quiet({timeZone:"America/New_York",quietHoursStart:"01:30",quietHoursEnd:"02:30"});
  check(p,"2026-03-08T06:29:59Z","ALLOW");check(p,"2026-03-08T06:30:00Z","DEFER");check(p,"2026-03-08T07:00:00Z","ALLOW");
});
test("DST fall-back defers both occurrences of a repeated local hour",()=>{
  const p=quiet({timeZone:"America/New_York",quietHoursStart:"01:00",quietHoursEnd:"02:00"});
  check(p,"2026-11-01T05:30:00Z","DEFER");check(p,"2026-11-01T06:30:00Z","DEFER");check(p,"2026-11-01T07:00:00Z","ALLOW");
});
test("quiet hours off ignores configured interval; invalid clock fails closed",()=>{
  check(quiet({quietHoursEnabled:false}),"2026-12-09T15:00:00Z","ALLOW");
  assert.deepEqual(evaluate(base(),new Date(NaN)),{action:"SKIP",code:"PREFERENCES_INVALID"});
});

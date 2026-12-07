import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolConnection } from "mysql2/promise";
import { localDayBounds, localWeekBounds } from "../src/services/dashboard-time.service.js";
import { readWeeklyRhythm } from "../src/services/weekly-rhythm.service.js";

test("weekly rhythm uses local Monday, seven ordered dates and exact UTC boundaries", () => {
  const instant = new Date("2026-12-06T16:30:00Z");
  const east = localWeekBounds("Asia/Makassar", instant);
  const west = localWeekBounds("Asia/Jakarta", instant);
  assert.equal(east.weekStart, "2026-12-07");
  assert.equal(east.weekEnd, "2026-12-13");
  assert.equal(west.weekStart, "2026-11-30");
  assert.equal(west.weekEnd, "2026-12-06");
  assert.equal(east.days[0].from, "2026-12-06T16:00:00Z");
  assert.equal(east.days[6].to, "2026-12-13T16:00:00Z");
  assert.deepEqual(east.days.map(d => d.date), Array.from({length:7},(_,i)=>`2026-12-${String(i+7).padStart(2,"0")}`));
  for(let i=0;i<6;i++) assert.equal(east.days[i].to,east.days[i+1].from);
  const year = localWeekBounds("Asia/Jakarta", new Date("2027-01-01T10:00:00Z"));
  assert.equal(year.weekStart,"2026-12-28"); assert.equal(year.weekEnd,"2027-01-03");
  assert.equal(localWeekBounds("Asia/Kathmandu",instant).days[0].from,"2026-11-29T18:15:00Z");
});

test("DST weeks have 167 or 169 hours, not seven fixed 24-hour days", () => {
  for (const [date, hours, dayHours] of [["2026-03-08",167,23],["2026-11-01",169,25]] as const) {
    const now = new Date(`${date}T12:00:00Z`);
    const week = localWeekBounds("America/New_York", now);
    assert.equal((Date.parse(week.days[6].to)-Date.parse(week.days[0].from))/3600000,hours);
    assert.equal((Date.parse(week.days[6].to)-Date.parse(week.days[6].from))/3600000,dayHours);
    assert.deepEqual(week.days[6],localDayBounds("America/New_York",now));
  }
});

test("aggregate is scoped to owner, independent of preview caps, and maps all seven days to numeric counters", async () => {
  const now = new Date("2026-12-07T12:00:00Z");
  const week = localWeekBounds("Asia/Jakarta",now);
  const mock = { execute: async (sql: string, params: unknown[]) => {
    assert.equal(sql.split(" UNION ALL ").length,7);
    assert.equal((sql.match(/a.idPengguna=\?/g)??[]).length,7);
    assert.equal(params.length,35);
    for(let i=0;i<7;i++) assert.deepEqual(params.slice(i*5,i*5+5),[week.days[i].date,"2026-12-07 12:00:00",42,week.days[i].from.slice(0,19).replace("T"," "),week.days[i].to.slice(0,19).replace("T"," ")]);
    return [week.days.map((d,i)=>({dayDate:d.date,total:i===0?"3":"0",completed:i===0?"1":"0",pending:i===0?"1":"0",cancelled:i===0?"1":"0",overdue:i===0?"1":"0"})).reverse(),[]];
  } } as unknown as PoolConnection;
  const result = await readWeeklyRhythm(mock,42,"Asia/Jakarta",now);
  assert.deepEqual(result.days[0],{date:"2026-12-07",total:3,completed:1,pending:1,cancelled:1,overdue:1});
  assert.deepEqual(result.days[6],{date:"2026-12-13",total:0,completed:0,pending:0,cancelled:0,overdue:0});
  assert.deepEqual([result.total,result.completed,result.pending,result.cancelled],[3,1,1,1]);
});

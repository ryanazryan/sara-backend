import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { localDayBounds, utcSql } from "../src/services/dashboard-time.service.js";

test("upcoming includes future starts today and later, stable ordering and owner isolation without changing today's agenda", async () => {
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (process.env.DB_NAME !== "sara_migration_test" || db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing writes outside sara_migration_test");
  }
  const users: number[] = [];
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => { if (server.listening) resolve(); else { server.once("listening", resolve); server.once("error", reject); } });
    const createUser = async () => {
      const [r] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna (nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())", ["Upcoming test", `${randomUUID()}@example.test`, "test-only-hash"]);
      users.push(r.insertId);
      return r.insertId;
    };
    const a = await createUser(), b = await createUser();
    const token = await issueAccessToken(a);
    const now = new Date();
    // Pick a fixed-offset IANA zone where the local clock is near noon, so the
    // same-day future fixture stays valid even when CI runs near local midnight.
    const offset = 12 - now.getUTCHours();
    const zone = offset === 0 ? "Etc/UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
    const bounds = localDayBounds(zone, now);
    const t = now.getTime(), end = Date.parse(bounds.to), hour = 3_600_000;
    assert.ok(t + hour < end);
    const sql = (ms: number | null) => ms === null ? null : utcSql(new Date(ms).toISOString());
    const activity = async (uid: number, name: string, start: number | null, status = "TO DO", finish: number | null = null) => {
      const [r] = await pool.execute<ResultSetHeader>("INSERT INTO Aktivitas (idPengguna,namaAktivitas,waktuMulai,waktuSelesai,status,kategori,prioritas) VALUES (?,?,?,?,?,?,?)", [uid, name, sql(start), sql(finish), status, "Kuliah", "Tinggi"]);
      return r.insertId;
    };
    const overdue = await activity(a, "Past today", t - hour);
    const ongoing = await activity(a, "Already started", t - hour, "TO DO", t + hour);
    const first = await activity(a, "Future today A", t + hour / 2);
    const tied = await activity(a, "Future today B", t + hour / 2);
    const next = await activity(a, "Next day", end + hour);
    const done = await activity(a, "Future done", t + hour / 4, "DONE");
    const cancelled = await activity(a, "Future cancelled", t + hour / 4, "CANCELLED");
    await activity(a, "Unscheduled", null);
    await activity(b, "Foreign future", t + hour / 8);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/dashboard/overview?timeZone=${encodeURIComponent(zone)}`;
    const read = async (suffix = "") => {
      const res = await fetch(base + suffix, { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      return body.data;
    };
    const full = await read();
    assert.equal(full.date, bounds.date);
    assert.deepEqual(full.upcomingActivities.map((x: { idAktivitas: number }) => x.idAktivitas), [first, tied, next]);
    const todayIds = full.todayActivities.map((x: { idAktivitas: number }) => x.idAktivitas);
    assert.deepEqual(new Set(todayIds), new Set([overdue, ongoing, first, tied, done, cancelled]));
    assert.equal(full.summary.totalToday, 6);
    assert.equal(full.summary.pendingToday, 4);
    const limited = await read("&todayLimit=1&upcomingLimit=1");
    assert.equal(limited.todayActivities.length, 1);
    assert.deepEqual(limited.upcomingActivities.map((x: { idAktivitas: number }) => x.idAktivitas), [first]);
    assert.deepEqual(limited.summary, full.summary);
  } finally {
    try { for (const uid of users) { await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [uid]); await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?", [uid]); await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [uid]); } }
    finally { try { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } finally { await pool.end(); } }
  }
});

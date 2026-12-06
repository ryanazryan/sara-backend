import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

test("activity completion cancels reminders atomically and list/detail/calendar agree", async () => {
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0].db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing non-test database");
  }
  const ids: number[] = [];
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => {
      if (server.listening) return resolve();
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
    for (let i = 0; i < 2; i++) {
      const [r] = await pool.execute<ResultSetHeader>(
        "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
        ["Lifecycle test", randomUUID() + "@example.test", "test-dummy"],
      );
      ids.push(r.insertId);
    }
    const token = await issueAccessToken(ids[0]),
      other = await issueAccessToken(ids[1]);
    async function call(method: string, path: string, body?: unknown, bearer = token) {
      const r = await fetch(base + path, {
        method,
        headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: r.status === 204 ? null : ((await r.json()) as any) };
    }
    const now = Date.now(),
      iso = (offset: number) => new Date(now + offset).toISOString();
    const created = await call("POST", "/aktivitas", {
      namaAktivitas: "MVP lifecycle",
      waktuMulai: iso(7200000),
      waktuSelesai: iso(10800000),
      reminder: { triggerAt: iso(3600000) },
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.data.hasReminder, true);
    const id = created.json.data.idAktivitas,
      rid = created.json.reminder.idReminder;
    const p = "/aktivitas/" + id;
    assert.equal((await call("GET", p)).json.data.hasReminder, true);
    assert.equal(
      (await call("GET", "/aktivitas?q=MVP%20lifecycle")).json.data[0].hasReminder,
      true,
    );
    const query = new URLSearchParams({ from: iso(0), to: iso(14400000) });
    assert.equal((await call("GET", "/schedule?" + query)).json.data[0].hasReminder, true);
    assert.equal((await call("GET", p, undefined, other)).status, 404);
    assert.equal((await call("POST", p + "/status", { status: "DONE" }, other)).status, 404);
    assert.equal((await call("POST", p + "/status", { status: "invalid" })).status, 422);
    const done = await call("POST", p + "/status", { status: "DONE" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.equal(done.json.data.hasReminder, false);
    const reminder = await call("GET", "/reminders/" + rid);
    assert.equal(reminder.json.data.status, "CANCELLED");
    assert.equal(reminder.json.data.revision, 2);
    assert.equal((await call("POST", p + "/reminders", { triggerAt: iso(3600000) })).status, 409);
    assert.equal((await call("PATCH", p, { status: "IN PROGRESS" })).status, 409);
    assert.equal((await call("POST", p + "/status", { status: "TO DO" })).status, 200);
    assert.equal((await call("GET", p)).json.data.hasReminder, false);
    const next = await call("POST", p + "/reminders", { triggerAt: iso(3600000) });
    assert.equal(next.status, 201);
    await pool.execute(
      `UPDATE activity_reminders
   SET status = 'DUE', dueAt = UTC_TIMESTAMP(6)
   WHERE idReminder = ?`,
      [next.json.data.idReminder],
    );

    const due = await call("GET", "/reminders/" + next.json.data.idReminder);

    assert.equal(due.status, 200);
    assert.equal(due.json.data.status, "DUE");
    assert.equal((await call("PATCH", p, { status: "CANCELLED" })).status, 200);
    assert.equal(
      (await call("GET", "/reminders/" + next.json.data.idReminder)).json.data.status,
      "CANCELLED",
    );
    assert.equal((await call("GET", "/schedule?" + query)).json.data[0].hasReminder, false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    try {
      for (const id of ids) {
        await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [id]);
        await pool.execute("DELETE FROM Kegiatan WHERE idPengguna=?", [id]);
        await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [id]);
      }
    } finally {
      await pool.end();
    }
  }
});

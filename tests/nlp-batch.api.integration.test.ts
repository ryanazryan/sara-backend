import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";

type Item = {
  itemId: string;
  state: string;
  structuredDraft: {
    namaAktivitas: string;
    waktuMulai: string | null;
    reminderTriggerAt: string | null;
  };
  conflicts: Array<{ idAktivitas: number }>;
  conflictingItemIds: string[];
};
type Preview = { id: string; state: string; activities: Item[]; requiresConfirmation: boolean };
type Confirmed = {
  batchId: string;
  activities: Array<{
    itemId: string;
    activity: { idAktivitas: number; namaAktivitas: string };
    reminder: null | { idReminder: number; triggerAt: string };
  }>;
};
type Envelope<T> = { success: boolean; code?: string; replayed?: boolean; data: T };
type CountRow = RowDataPacket & { total: number | string };
const GEMINI =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
const sqlDate = (iso: string) => iso.slice(0, 19).replace("T", " ");

test("batch API ownership, selection, conflict recheck, replay, atomic rollback and expiry on real MySQL", async (t) => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [db]: [RowDataPacket[], unknown] =
    await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing non-test database");
  }
  const originalFetch = globalThis.fetch;
  const oldKey = process.env.LLM_API_KEY,
    oldModel = process.env.LLM_MODEL,
    oldEnabled = process.env.NLP_BATCH_ENABLED;
  const owners: number[] = [];
  let providerCalls = 0,
    providerMode: "ok" | "bad" = "ok";
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai/batch`;
    async function fixture() {
      const [r]: [ResultSetHeader, unknown] = await pool.execute<ResultSetHeader>(
        "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
        ["Batch test", randomUUID() + "@example.test", "test-only"],
      );
      owners.push(r.insertId);
      return { id: r.insertId, token: await issueAccessToken(r.insertId) };
    }
    const a = await fixture(),
      b = await fixture();
    async function call<T = unknown>(
      method: string,
      path: string,
      token?: string,
      payload?: unknown,
    ) {
      const response = await originalFetch(base + path, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      return { status: response.status, body: (await response.json()) as Envelope<T> };
    }
    const input = (text: string) => ({ text, timeZone: "Asia/Makassar", locale: "id-ID" });
    const parse = (text: string, token = a.token) =>
      call<Preview>("POST", "/parse", token, input(text));
    const read = (id: string, token = a.token) =>
      call<Preview>("GET", `/interpretations/${id}`, token);
    const confirm = (id: string, items: unknown[], token = a.token) =>
      call<Confirmed>("POST", `/interpretations/${id}/confirm`, token, { items });
    const select = (item: Item) => ({ itemId: item.itemId });
    const selectAll = (p: Preview) => p.activities.map(select);
    async function snapshot(owner: number) {
      const counts: number[] = [];
      for (const q of [
        "SELECT COUNT(*) AS total FROM Aktivitas WHERE idPengguna=?",
        "SELECT COUNT(*) AS total FROM activity_reminders r JOIN Aktivitas a ON a.idAktivitas=r.idAktivitas WHERE a.idPengguna=?",
        "SELECT COUNT(*) AS total FROM aktivitas_history WHERE idPengguna=?",
        "SELECT COUNT(*) AS total FROM nlp_interpretations WHERE idPengguna=?",
      ]) {
        const [rows]: [CountRow[], unknown] = await pool.execute<CountRow[]>(q, [owner]);
        counts.push(Number(rows[0].total));
      }
      return counts;
    }
    process.env.LLM_API_KEY = "synthetic-key";
    process.env.LLM_MODEL = "gemini-3.5-flash-lite";
    globalThis.fetch = async (url, init) => {
      if (url === GEMINI) {
        providerCalls++;
        if (providerMode === "bad") return Response.json({ candidates: [] });
        const raw = JSON.parse(String(init?.body));
        const source = raw.contents[0].parts[0].text as string;
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  { text: JSON.stringify({ segments: source.split(";").map((s) => s.trim()) }) },
                ],
              },
            },
          ],
        });
      }
      // No other upstream requests are allowed in this fixture.
      throw Error("Unexpected external fetch in batch integration test");
    };
    const missing = randomUUID();
    assert.equal(
      (await call("POST", "/parse", undefined, input("Buat aktivitas uji"))).status,
      401,
    );
    assert.equal((await read(missing, "invalid-token")).status, 401);
    assert.equal(
      (await call("POST", `/interpretations/${missing}/confirm`, undefined, { items: [] })).status,
      401,
    );
    assert.equal(providerCalls, 0);
    assert.deepEqual(await snapshot(a.id), [0, 0, 0, 0]);

    // Disabled parsing must not call Gemini or persist a preview.
    process.env.NLP_BATCH_ENABLED = "false";
    const disabled = await parse("Buat aktivitas uji", b.token);
    assert.equal(disabled.status, 503);
    assert.equal(disabled.body.code, "BATCH_DISABLED");
    assert.equal(providerCalls, 0);
    const [disabledRows]: [CountRow[], unknown] = await pool.execute<CountRow[]>(
      "SELECT COUNT(*) AS total FROM nlp_batch_interpretations WHERE idPengguna=?",
      [b.id],
    );
    assert.equal(Number(disabledRows[0].total), 0);
    process.env.NLP_BATCH_ENABLED = "true";

    // Parse persists only a batch preview; cross-owner requests cannot access it.
    const p = await parse(
      "Buat jadwal besok kuliah jam 8 pagi; rapat jam 1 siang; ingatkan saya belajar jam 7 malam",
    );
    assert.equal(p.status, 200);
    const first = p.body.data;
    assert.equal(first.state, "PENDING");
    assert.equal(first.requiresConfirmation, true);
    assert.equal(first.activities.length, 3);
    assert.ok(first.activities.every((i) => i.state === "READY"));
    assert.equal(providerCalls, 1);
    assert.deepEqual(await snapshot(a.id), [0, 0, 0, 0]);
    assert.equal((await read(first.id, b.token)).status, 404);
    assert.equal((await confirm(first.id, selectAll(first), b.token)).status, 404);
    // Turning off new parsing must not invalidate existing previews or confirmations.
    process.env.NLP_BATCH_ENABLED = "false";
    assert.equal((await read(first.id)).body.data.id, first.id);
    assert.equal((await confirm(first.id, [{ itemId: randomUUID() }])).status, 422);

    // Concurrent identical confirmations: one write, one idempotent replay.
    const chosen = [select(first.activities[0]), select(first.activities[2])];
    const pair = await Promise.all([
      confirm(first.id, chosen),
      confirm(first.id, [...chosen].reverse()),
    ]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);
    assert.equal(pair.find((r) => r.status === 200)?.body.replayed, true);
    assert.equal(pair.find((r) => r.status === 201)?.body.replayed, false);
    assert.deepEqual(pair[0].body.data, pair[1].body.data);
    assert.equal(pair[0].body.data.activities.length, 2);
    assert.equal(pair[0].body.data.activities.filter((i) => i.reminder !== null).length, 1);
    assert.deepEqual(await snapshot(a.id), [2, 1, 2, 0]);
    const [history]: [RowDataPacket[], unknown] = await pool.execute<RowDataPacket[]>(
      "SELECT actorSource,actorReferenceId,actorIdPengguna FROM aktivitas_history WHERE idPengguna=?",
      [a.id],
    );
    assert.ok(
      history.length === 2 &&
        history.every(
          (r) =>
            r.actorSource === "NLP_CONFIRM" &&
            r.actorReferenceId === first.id &&
            Number(r.actorIdPengguna) === a.id,
        ),
    );
    assert.equal((await confirm(first.id, selectAll(first))).body.code, "CONFIRM_PAYLOAD_CONFLICT");
    assert.equal((await read(first.id)).body.data.state, "CONFIRMED");
    console.log(
      "PASS ownership, no activity at parse, concurrent replay, selected reminder and history",
    );

    process.env.NLP_BATCH_ENABLED = "true";

    // Internal collision rejects the whole selection; a valid subset remains possible.
    const internal = await parse("Buat jadwal besok baca jam 10 pagi; diskusi jam 10.05 pagi");
    assert.equal(internal.status, 200);
    const ip = internal.body.data;
    assert.deepEqual(ip.activities[0].conflictingItemIds, [ip.activities[1].itemId]);
    const beforeInternal = await snapshot(a.id);
    const collision = await confirm(ip.id, selectAll(ip));
    assert.equal(collision.status, 409);
    assert.equal(collision.body.code, "BATCH_INTERNAL_CONFLICT");
    assert.deepEqual(await snapshot(a.id), beforeInternal);
    assert.equal((await confirm(ip.id, [select(ip.activities[0])])).status, 201);
    console.log("PASS internal conflict and valid subset");

    // Introduce a new real schedule conflict AFTER preview.
    const external = await parse("Buat jadwal besok olahraga jam 15.00; review jam 16.00");
    assert.equal(external.status, 200);
    const ep = external.body.data;
    assert.ok(ep.activities.every((i) => i.conflicts.length === 0));
    const late = ep.activities[1].structuredDraft.waktuMulai;
    assert.ok(late);
    await pool.execute(
      "INSERT INTO Aktivitas(idPengguna,namaAktivitas,waktuMulai,status) VALUES (?,?,?,'TO DO')",
      [a.id, "Late conflict fixture", sqlDate(late)],
    );
    const beforeExternal = await snapshot(a.id);
    const blocked = await confirm(ep.id, selectAll(ep));
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "SCHEDULE_CONFLICT");
    assert.deepEqual(await snapshot(a.id), beforeExternal);
    assert.equal((await read(ep.id)).body.data.activities[1].conflicts.length, 1);
    console.log("PASS conflict introduced after preview; no partial writes");

    // Inject a failure immediately before the second activity INSERT, on an
    // actual pooled MySQL transaction. First INSERT and history are real.
    const rollback = await parse("Buat jadwal besok latihan jam 17.00; evaluasi jam 18.00");
    assert.equal(rollback.status, 200);
    const rp = rollback.body.data;
    const beforeRollback = await snapshot(a.id);
    let attempts = 0;
    const acquire = pool.getConnection.bind(pool);
    const fault = t.mock.method(pool, "getConnection", async () => {
      const connection = await acquire();
      const execute = connection.execute,
        release = connection.release;
      connection.execute = function (...args: unknown[]) {
        if (
          typeof args[0] === "string" &&
          args[0].startsWith("INSERT INTO Aktivitas(") &&
          ++attempts === 2
        )
          return Promise.reject(new Error("Synthetic second activity write failure"));
        return Reflect.apply(execute, connection, args);
      } as typeof connection.execute;
      connection.release = function () {
        connection.execute = execute;
        connection.release = release;
        release.call(connection);
      };
      return connection;
    });
    try {
      const failed = await confirm(rp.id, selectAll(rp));
      assert.equal(failed.status, 500);
      assert.equal(attempts, 2);
    } finally {
      fault.mock.restore();
    }
    assert.deepEqual(await snapshot(a.id), beforeRollback);
    assert.equal((await read(rp.id)).body.data.state, "PENDING");
    assert.equal((await confirm(rp.id, selectAll(rp))).status, 201);
    console.log("PASS real transaction rollback after first write and safe retry");

    // Clarification must be resolved by explicit overrides, including reminder policy.
    const ambiguous = await parse("Buat jadwal besok membaca jam 9; menulis jam 22.00");
    assert.equal(ambiguous.status, 200);
    const ap = ambiguous.body.data;
    assert.equal(ap.activities[0].state, "NEEDS_CLARIFICATION");
    assert.equal(ap.activities[1].state, "READY");
    const beforeClarification = await snapshot(a.id);
    const unresolved = await confirm(ap.id, [select(ap.activities[0])]);
    assert.equal(unresolved.status, 409);
    assert.equal(unresolved.body.code, "DRAFT_NOT_READY");
    assert.deepEqual(await snapshot(a.id), beforeClarification);
    const knownTime = ap.activities[1].structuredDraft.waktuMulai;
    assert.ok(knownTime);
    const correctedTime = new Date(Date.parse(knownTime) - 3600_000).toISOString();
    assert.equal(
      (
        await confirm(ap.id, [
          {
            itemId: ap.activities[0].itemId,
            overrides: { waktuMulai: correctedTime, reminderTriggerAt: null },
          },
        ])
      ).status,
      201,
    );
    console.log("PASS explicit correction of an ambiguous draft");

    // Expiry uses the other user's separate parse budget; keep DB CHECK valid.
    const exp = await parse("Buat aktivitas catat laporan; catat agenda", b.token);
    assert.equal(exp.status, 200);
    await pool.execute(
      "UPDATE nlp_batch_interpretations SET referenceAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 20 MINUTE),expiresAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 5 MINUTE) WHERE idBatch=? AND idPengguna=?",
      [exp.body.data.id, b.id],
    );
    assert.equal((await read(exp.body.data.id, b.token)).body.data.state, "EXPIRED");
    const expired = await confirm(exp.body.data.id, selectAll(exp.body.data), b.token);
    assert.equal(expired.status, 409);
    assert.equal(expired.body.code, "DRAFT_EXPIRED");
    assert.deepEqual(await snapshot(b.id), [0, 0, 0, 0]);
    providerMode = "bad";
    const invalid = await parse("Buat aktivitas catat laporan; catat agenda", b.token);
    assert.equal(invalid.status, 502);
    const [rows]: [CountRow[], unknown] = await pool.execute<CountRow[]>(
      "SELECT COUNT(*) AS total FROM nlp_batch_interpretations WHERE idPengguna=?",
      [b.id],
    );
    assert.equal(Number(rows[0].total), 1);
    console.log("PASS expiry and malformed provider response without new draft");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = oldModel;
    if (oldEnabled === undefined) delete process.env.NLP_BATCH_ENABLED;
    else process.env.NLP_BATCH_ENABLED = oldEnabled;
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    } finally {
      try {
        for (const owner of owners) {
          await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [owner]);

          await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [owner]);
        }
      } finally {
        await pool.end();
      }
    }
  }
});

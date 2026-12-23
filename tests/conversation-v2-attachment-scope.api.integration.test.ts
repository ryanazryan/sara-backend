import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { jpeg } from "./multimodal.fixtures.js";

test("new attachment does not revive earlier drafts; provider retries preserve three-agenda context and explicit save", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw new Error("Refusing non-test database");
  }
  const settings = {
    CONVERSATION_V2_ENABLED: "true",
    MULTIMODAL_ENABLED: "true",
    LLM_API_KEY: "mock-only",
    LLM_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai",
    LLM_MODEL: "gemini-3.5-flash-lite",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const realFetch = globalThis.fetch;
  const names = ["Rapat evaluasi", "Belajar matematika", "Review project"];
  // Future dates relative to test execution, not hard-coded January 2027.
  const day = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const times = ["09:00:00", "13:00:00", "15:30:00"].map(time => day + "T" + time + "+08:00");
  const extracted = day + "\n09.00 Rapat evaluasi\n13.00 Belajar matematika\n15.30 Review project";
  const reviewed = "AGENDA TESTING SARA\n" + extracted;
  let uid: number | undefined, mediaCalls = 0, answerCalls = 0, attachmentCalls = 0;
  let failAnswer = true, failAttachment = true;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith(":generateContent")) {
      if (++mediaCalls === 1) return new Response("private upstream", { status: 503 });
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ extractedText: extracted }) }] } }] });
    }
    if (!url.endsWith("/chat/completions")) return realFetch(input, init);
    const ctx = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    let result: Record<string, unknown>;
    if (ctx.text === "Draf lama") {
      result = { reply: "Draf sebelumnya", intent: "create", newDraft: { namaAktivitas: "Draf lama", waktuMulai: new Date(Date.now() + 86400000).toISOString() } };
    } else if (ctx.text === "") {
      attachmentCalls++;
      assert.deepEqual(ctx.active, []);
      assert.equal(ctx.attachments[0].text, reviewed);
      if (failAttachment) return new Response("private upstream", { status: 503 });
      result = { intent: "clarify", reply: "Ditemukan 3 agenda. Jadwalkan ketiganya?" };
    } else if (ctx.text === "ya") {
      answerCalls++;
      assert.deepEqual(ctx.active, []);
      assert.equal(ctx.attachments[0].text, reviewed);
      assert.ok(ctx.recent.some((m: { text: string }) => m.text.includes("Jadwalkan ketiganya?")));
      if (failAnswer || answerCalls === 3) return new Response("private upstream", { status: 503 });
      result = { intent: "batch", reply: "Tinjau tiga agenda", newDrafts: names.map((namaAktivitas, i) => ({ namaAktivitas, waktuMulai: times[i] })) };
    } else {
      throw new Error("Unexpected synthetic turn");
    }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] });
  };

  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v2/ai";
    const [user] = await pool.execute<ResultSetHeader>("INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())", ["V2 scope test", randomUUID()+"@example.test", "test-dummy"]);
    const userId = user.insertId;
    uid = userId;
    const token = await issueAccessToken(userId);
    const auth = { Authorization: "Bearer " + token };
    const call = async (path: string, body?: object) => {
      const response = await realFetch(base + path, body ? {
        method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body),
      } : { headers: auth });
      return { status: response.status, body: await response.json() as any };
    };
    const msg = (conversationId: string | null, fields: object) => ({
      conversationId, action: "message", clientTurnId: randomUUID(), timeZone: "Asia/Makassar", ...fields,
    });
    const count = async () => {
      const [rows] = await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS n FROM Aktivitas WHERE idPengguna=?", [userId]);
      return Number(rows[0].n);
    };
    const old = await call("/conversation", msg(null, { text: "Draf lama" }));
    assert.equal(old.status, 200, JSON.stringify(old.body));
    const thread = old.body.data.conversationId;
    const oldVersion = old.body.data.draft.version;
    const media = await realFetch(base + "/attachments", {
      method: "POST", headers: { ...auth, "Content-Type": "image/jpeg" }, body: Uint8Array.from(jpeg),
    });
    assert.equal(media.status, 201);
    assert.equal(mediaCalls, 2);
    const id = (await media.json()).data.attachmentId;

    const startRequest = msg(thread, { attachmentIds: [id], attachmentReviews: [{ attachmentId: id, extractedText: reviewed }] });
    // A failed provider call must leave the old draft and its version untouched.
    const failedStart = await call("/conversation", startRequest);
    assert.equal(failedStart.status, 503);
    assert.equal(attachmentCalls, 2);
    const beforeStart = await call("/conversations/" + thread);
    assert.equal(beforeStart.body.data.draft.version, oldVersion);
    assert.equal(beforeStart.body.data.draft.state, "READY");
    failAttachment = false;
    const start = await call("/conversation", startRequest);
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.data.status, "needs_clarification");
    assert.equal(start.body.data.draft, null);
    assert.deepEqual(start.body.data.items, []);
    assert.equal((await call("/conversation", startRequest)).body.data.replayed, true);
    assert.equal(attachmentCalls, 3);

    const detailPath = "/conversations/" + thread;
    const detail = await call(detailPath);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.draft, null);
    const list = await call("/conversations");
    assert.equal(list.body.data.find((x: any) => x.idConversation === thread).status, "needs_clarification");
    const oldConfirm = await call("/conversation", { conversationId: thread, action: "confirm", clientTurnId: randomUUID(), confirmation: { draftVersion: oldVersion } });
    assert.equal(oldConfirm.status, 409);
    assert.equal(await count(), 0);

    const answer = msg(thread, { text: "ya" });
    const failed = await call("/conversation", answer);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.code, "NLP_UNAVAILABLE");
    assert.equal(answerCalls, 2);
    const afterFailure = await call(detailPath);
    assert.equal(afterFailure.body.data.draft, null);
    assert.equal(afterFailure.body.data.messages.length, detail.body.data.messages.length);
    assert.equal(await count(), 0);

    failAnswer = false;
    const recovered = await call("/conversation", answer);
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.equal(answerCalls, 4);
    assert.equal(recovered.body.data.status, "draft_ready");
    assert.equal(recovered.body.data.draft.version, oldVersion + 1);
    const items = recovered.body.data.items;
    assert.equal(items.length, 3);
    assert.deepEqual(items.map((item: any) => item.structuredDraft.namaAktivitas), names);
    assert.deepEqual(items.map((item: any) => Date.parse(item.structuredDraft.waktuMulai)), times.map(Date.parse));
    assert.equal(await count(), 0);
    const replay = await call("/conversation", answer);
    assert.equal(replay.body.data.replayed, true);
    assert.equal(answerCalls, 4);
    const saved = await call("/conversation", { conversationId: thread, action: "confirm", clientTurnId: randomUUID(), confirmation: { draftVersion: recovered.body.data.draft.version, itemIds: items.map((item: any) => item.itemId) } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.saved.length, 3);
    assert.equal(await count(), 3);

    const expiredOld = await call("/conversation", msg(null, { text: "Draf lama" }));
    assert.equal(expiredOld.status, 200);
    const expiredThread = expiredOld.body.data.conversationId;
    await pool.execute("UPDATE ai_conversation_v2_drafts SET expiresAt=DATE_SUB(UTC_TIMESTAMP(6),INTERVAL 1 SECOND) WHERE idConversation=?", [expiredThread]);
    const newScope = await call("/conversation", msg(expiredThread, { attachmentIds: [id], attachmentReviews: [{ attachmentId: id, extractedText: reviewed }] }));
    assert.equal(newScope.status, 200, JSON.stringify(newScope.body));
    assert.equal(newScope.body.data.draft, null);
    const expiredFollow = await call("/conversation", msg(expiredThread, { text: "ya" }));
    assert.equal(expiredFollow.status, 200, JSON.stringify(expiredFollow.body));
    assert.equal(expiredFollow.body.data.items.length, 3);
    assert.equal(await count(), 3);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    try {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    } finally {
      try {
        if (uid !== undefined) {
          await pool.execute("DELETE FROM Aktivitas WHERE idPengguna=?", [uid]);
          await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [uid]);
        }
      } finally { await pool.end(); }
    }
  }
});

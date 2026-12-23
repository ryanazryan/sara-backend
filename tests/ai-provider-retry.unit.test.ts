import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchInferenceWithRetry } from "../src/services/ai-provider-retry.service.js";
import { referencesCurrentDraft } from "../src/services/conversation-v2-context.service.js";

test("temporary upstream HTTP 503 retries once using the identical inference request", async () => {
  const controller = new AbortController();
  const options = { method: "POST", signal: controller.signal, body: "synthetic" };
  let calls = 0;
  const result = await fetchInferenceWithRetry("conversation", async (url, init) => {
    assert.equal(url, "https://example.test");
    assert.equal(init, options);
    return ++calls === 1 ? new Response("not logged", { status: 503 }) : Response.json({ ok: true });
  }, "https://example.test", options);
  assert.equal(calls, 2);
  assert.deepEqual(await result.json(), { ok: true });
});

test("retry is capped and permanent or quota errors do not retry", async () => {
  for (const status of [503, 429, 400, 401, 403, 404]) {
    let calls = 0;
    const result = await fetchInferenceWithRetry("media", async () => {
      calls++;
      return new Response("not logged", { status });
    }, "https://example.test", { signal: new AbortController().signal });
    assert.equal(result.status, status);
    assert.equal(calls, status === 503 ? 2 : 1);
    await result.body?.cancel();
  }
});

test("transport failure retries once; abort stops a scheduled retry", async () => {
  let calls = 0;
  const recovered = await fetchInferenceWithRetry("conversation", async () => {
    if (++calls === 1) throw new TypeError("synthetic private transport error");
    return Response.json({ ok: true });
  }, "https://example.test", { signal: new AbortController().signal });
  assert.equal(recovered.status, 200);
  assert.equal(calls, 2);
  await recovered.body?.cancel();
  const controller = new AbortController();
  calls = 0;
  const abortTimer = setTimeout(() => controller.abort(), 20);
  try {
    await assert.rejects(fetchInferenceWithRetry("conversation", async () => {
      calls++;
      return new Response(null, { status: 503 });
    }, "https://example.test", { signal: controller.signal }), { name: "AbortError" });
    assert.equal(calls, 1);
  } finally {
    clearTimeout(abortTimer);
  }
});

test("no-current-draft marker hides historical drafts, but legacy history still works", () => {
  assert.equal(referencesCurrentDraft({ role: "ASSISTANT", content: { draftVersion: null } }, 1), false);
  assert.equal(referencesCurrentDraft({ role: "ASSISTANT", content: { draftVersion: 1 } }, 1), true);
  assert.equal(referencesCurrentDraft({ role: "ASSISTANT", content: { draftVersion: 2 } }, 1), false);
  assert.equal(referencesCurrentDraft({ role: "ASSISTANT", content: { status: "draft_ready" } }, 1), true);
  assert.equal(referencesCurrentDraft(undefined, 1), true);
});

test("V2 chat recovers from upstream 503 and returns three proposals from the same reviewed attachment", async () => {
  const { callConversationModel } = await import("../src/services/conversation-v2-model.service.js");
  const env = { LLM_API_KEY: "mock-only", LLM_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai", LLM_MODEL: "gemini-3.5-flash-lite" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const text = "15 Januari 2030\n09.00 Rapat\n13.00 Belajar\n15.30 Review";
    const ctx = {
      text: "ya", timeZone: "Asia/Makassar", referenceAt: "2029-12-23T00:00:00Z",
      recent: [{ role: "ASSISTANT", text: "Jadwalkan ketiganya?" }],
      active: [], attachments: [{ sourceType: "IMAGE", text }],
    };
    const result = {
      reply: "Tinjau ketiga agenda", intent: "batch",
      newDrafts: ["Rapat", "Belajar", "Review"].map((namaAktivitas, i) => ({
        namaAktivitas, waktuMulai: "2030-01-15T" + ["09:00", "13:00", "15:30"][i] + ":00+08:00",
      })),
    };
    let calls = 0;
    const actual = await callConversationModel(ctx, async (_url, init) => {
      const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
      assert.deepEqual(input.attachments, ctx.attachments);
      assert.deepEqual(input.active, []);
      assert.equal(input.text, "ya");
      return ++calls === 1 ? new Response(null, { status: 503 }) :
        Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] });
    });
    assert.equal(calls, 2);
    assert.deepEqual(actual, result);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("native OCR recovers from upstream 503 without changing the reviewed text", async () => {
  const { extractMedia } = await import("../src/services/multimodal.service.js");
  const { jpeg } = await import("./multimodal.fixtures.js");
  let calls = 0;
  const extractedText = "15 Januari 2030 09.00 Rapat";
  const result = await extractMedia(jpeg, "image/jpeg", { MULTIMODAL_ENABLED: "true", LLM_API_KEY: "mock-only" }, async () => {
    return ++calls === 1 ? new Response(null, { status: 503 }) :
      Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ extractedText }) }] } }] });
  });
  assert.equal(calls, 2);
  assert.deepEqual(result, { sourceType: "IMAGE", extractedText, requiresReview: true });
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import app from "../src/app.js";
import pool from "../src/config/database.js";
import { issueAccessToken } from "../src/services/auth.service.js";
import { png, pdf } from "./multimodal.fixtures.js";
import { MAX_MEDIA_BYTES } from "../src/validators/multimodal.validators.js";
test("authenticated media extraction is bounded, review-only and never creates activities or interpretations", async () => {
  assert.equal(process.env.DB_NAME, "sara_migration_test");
  const [db] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  if (db[0]?.db !== "sara_migration_test") {
    await pool.end();
    throw Error("Refusing non-test database");
  }
  const keys = ["MULTIMODAL_ENABLED", "LLM_API_KEY", "LLM_MODEL"] as const;
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const original = globalThis.fetch;
  let user: number | undefined,
    providerCalls = 0,
    mode: "ok" | "quota" | "bad" = "ok";
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;
    const [u] = await pool.execute<ResultSetHeader>(
      "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
      ["Media test", randomUUID() + "@example.test", "test-only"],
    );
    user = u.insertId;
    const token = await issueAccessToken(user);
    const send = (path: string, body: Buffer, mime: string, auth = true) =>
      original(base + path, {
        method: "POST",
        headers: { "Content-Type": mime, ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
        body: Uint8Array.from(body),
      });
    globalThis.fetch = async (input, init) => {
      if (
        input ===
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"
      ) {
        providerCalls++;
        if (mode === "quota") return new Response("upstream private content", { status: 429 });
        if (mode === "bad") return Response.json({ candidates: [] });
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  { text: JSON.stringify({ extractedText: "Rapat SARA 20 Desember 2026 14:30" }) },
                ],
              },
            },
          ],
        });
      }
      return original(input, init);
    };
    process.env.LLM_API_KEY = "synthetic-key";
    process.env.LLM_MODEL = "gemini-3.5-flash-lite";
    process.env.MULTIMODAL_ENABLED = "false";
    // Shared 5/account budget: only five authenticated requests on this fixture.
    assert.equal((await send("/image/extract", png, "image/png", false)).status, 401);
    assert.equal((await send("/document/extract", pdf, "application/pdf", false)).status, 401);
    assert.equal((await send("/image/extract", png, "image/png")).status, 503);
    process.env.MULTIMODAL_ENABLED = "true";
    assert.equal((await send("/image/extract", pdf, "application/pdf")).status, 415);
    assert.equal((await send("/image/extract", pdf, "image/png")).status, 422);
    const image = await send("/image/extract", png, "image/png");
    assert.equal(image.status, 200);
    assert.deepEqual(await image.json(), {
      success: true,
      data: {
        sourceType: "IMAGE",
        extractedText: "Rapat SARA 20 Desember 2026 14:30",
        requiresReview: true,
      },
    });
    const doc = await send("/document/extract", pdf, "application/pdf");
    assert.equal(doc.status, 200);
    assert.equal((await doc.json()).data.sourceType, "DOCUMENT");
    assert.equal(providerCalls, 2);
    assert.equal((await send("/image/extract", png, "image/png")).status, 429);
    assert.equal(providerCalls, 2);
    type CountRow = RowDataPacket & {
      total: number | string;
    };

    for (const table of ["Aktivitas", "nlp_interpretations"] as const) {
      const [rows]: [CountRow[], unknown] = await pool.execute<CountRow[]>(
        `SELECT COUNT(*) AS total FROM ${table} WHERE idPengguna=?`,
        [user],
      );

      assert.equal(
        Number(rows[0].total),
        0,
        `${table} must not contain rows created by media extraction`,
      );
    }
    // Different synthetic owner gets a separate budget for provider failures and oversized body.
    const [v] = await pool.execute<ResultSetHeader>(
      "INSERT INTO Pengguna(nama,email,password,tanggalDaftar,emailVerifiedAt) VALUES (?,?,?,CURRENT_DATE(),UTC_TIMESTAMP())",
      ["Media error test", randomUUID() + "@example.test", "test-only"],
    );
    try {
      const second = await issueAccessToken(v.insertId);
      const call = (body: Buffer) =>
        original(base + "/image/extract", {
          method: "POST",
          headers: { "Content-Type": "image/png", Authorization: `Bearer ${second}` },
          body: Uint8Array.from(body),
        });
      assert.equal((await call(Buffer.alloc(MAX_MEDIA_BYTES + 1))).status, 413);
      assert.equal(providerCalls, 2);
      mode = "quota";
      const quota = await call(png);
      assert.equal(quota.status, 429);
      assert.equal((await quota.json()).code, "MEDIA_PROVIDER_RATE_LIMITED");
      // Reject compressed HTTP uploads before provider access.
      const callsBeforeCompressed = providerCalls;

      const compressed = await original(base + "/image/extract", {
        method: "POST",
        headers: {
          "Content-Type": "image/png",
          "Content-Encoding": "gzip",
          Authorization: `Bearer ${second}`,
        },
        body: Uint8Array.from(png),
      });

      assert.equal(compressed.status, 415);
      assert.equal((await compressed.json()).code, "MEDIA_TYPE");
      assert.equal(providerCalls, callsBeforeCompressed);
      mode = "bad";
      assert.equal((await call(png)).status, 502);
    } finally {
      await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [v.insertId]);
    }
  } finally {
    globalThis.fetch = original;
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
    try {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    } finally {
      try {
        if (user !== undefined)
          await pool.execute("DELETE FROM Pengguna WHERE idPengguna=?", [user]);
      } finally {
        await pool.end();
      }
    }
  }
});

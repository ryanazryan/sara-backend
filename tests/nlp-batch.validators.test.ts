import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseBatchRequest,
  parseBatchConfirmRequest,
  MAX_BATCH_TEXT_CHARS,
} from "../src/validators/nlp-batch.validators.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const zone = "Asia/Makassar";

test("accepts bounded batch text with existing timezone validation", () => {
  const result = parseBatchRequest({
    text: "  Jadwalkan besok kuliah jam 8 pagi dan rapat jam 1 siang  ",
    timeZone: zone,
  });

  assert.ok(result.ok);
  assert.equal(result.data.locale, "id-ID");
  assert.equal(result.data.timeZone, zone);
  assert.equal(
    result.data.text,
    "Jadwalkan besok kuliah jam 8 pagi dan rapat jam 1 siang",
  );
});

test("accepts exactly 4096 characters and rejects oversized input", () => {
  assert.equal(
    parseBatchRequest({
      text: "a".repeat(MAX_BATCH_TEXT_CHARS),
      timeZone: zone,
    }).ok,
    true,
  );

  assert.equal(
    parseBatchRequest({
      text: "a".repeat(MAX_BATCH_TEXT_CHARS + 1),
      timeZone: zone,
    }).ok,
    false,
  );
});

test("rejects invalid timezone, locale, fields and control characters", () => {
  for (const input of [
    { text: "abc", timeZone: zone },
    { text: "buat jadwal", timeZone: "Invalid/Zone" },
    { text: "buat jadwal", timeZone: zone, locale: "en-US" },
    { text: "buat jadwal", timeZone: zone, idPengguna: 1 },
    { text: "buat\u0000jadwal", timeZone: zone },
    null,
    [],
  ]) {
    assert.equal(parseBatchRequest(input).ok, false);
  }
});

test("accepts selected activities with optional validated overrides", () => {
  const result = parseBatchConfirmRequest({
    items: [
      {
        itemId: A,
        overrides: {
          namaAktivitas: "  Kuliah database  ",
          waktuMulai: "2026-12-20T08:00:00+08:00",
        },
      },
      { itemId: B },
    ],
  });

  assert.ok(result.ok);

  assert.deepEqual(result.data.items, [
    {
      itemId: A,
      overrides: {
        namaAktivitas: "Kuliah database",
        waktuMulai: "2026-12-20T00:00:00Z",
      },
    },
    {
      itemId: B,
      overrides: {},
    },
  ]);
});

test("normalizes selection ordering and UUID case", () => {
  const first = parseBatchConfirmRequest({
    items: [{ itemId: B }, { itemId: A.toUpperCase() }],
  });

  const second = parseBatchConfirmRequest({
    items: [{ itemId: A }, { itemId: B }],
  });

  assert.ok(first.ok);
  assert.ok(second.ok);

  assert.deepEqual(first.data, second.data);
});

test("rejects duplicate item identifiers including case variants", () => {
  const result = parseBatchConfirmRequest({
    items: [
      { itemId: A },
      { itemId: A.toUpperCase() },
    ],
  });

  assert.equal(result.ok, false);
});

test("rejects empty, oversized or malformed selections", () => {
  for (const input of [
    { items: [] },
    { items: Array.from({ length: 11 }, () => ({ itemId: A })) },
    { items: [{ itemId: "invalid" }] },
    { items: [{ itemId: A, idPengguna: 1 }] },
    { items: [{ itemId: A }], force: true },
    { items: [{ itemId: A, overrides: null }] },
    null,
    {},
  ]) {
    assert.equal(parseBatchConfirmRequest(input).ok, false);
  }
});

test("rejects unsafe or invalid confirmation overrides", () => {
  for (const overrides of [
    { idPengguna: 1 },
    { status: "DONE" },
    { namaAktivitas: "" },
    { waktuMulai: "invalid-date" },
    { reminderTriggerAt: "invalid-date" },
    { idKegiatan: -1 },
    { idKegiatan: "123" },
  ]) {
    assert.equal(
      parseBatchConfirmRequest({
        items: [{ itemId: A, overrides }],
      }).ok,
      false,
    );
  }
});

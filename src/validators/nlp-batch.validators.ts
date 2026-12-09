import {
  parseNlpRequest,
  parseConfirmRequest,
  validInterpretationId,
  type ConfirmOverrides,
  type Validation,
} from "./nlp.validators.js";

export const MAX_BATCH_TEXT_CHARS = 4096;
export const MAX_BATCH_ITEMS = 10;
export const BATCH_EXPIRY_MS = 15 * 60_000;

export type BatchParseInput = {
  text: string;
  timeZone: string;
  locale: "id-ID";
};

export type BatchConfirmItem = {
  itemId: string;
  overrides: ConfirmOverrides;
};

export type BatchConfirmInput = {
  items: BatchConfirmItem[];
};

function invalid<T>(message: string): Validation<T> {
  return { ok: false, message };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function known(
  value: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  return Object.keys(value).every((key) => fields.includes(key));
}

export function parseBatchRequest(
  input: unknown,
): Validation<BatchParseInput> {
  const body = record(input);

  if (!body || !known(body, ["text", "timeZone", "locale"])) {
    return invalid("Invalid batch request or unexpected field");
  }

  if (
    typeof body.text !== "string" ||
    body.text.trim().length < 4 ||
    body.text.length > MAX_BATCH_TEXT_CHARS
  ) {
    return invalid("text must contain 4-4096 characters");
  }

  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.text)) {
    return invalid("text contains unsupported control characters");
  }

  // Reuse the existing locale and timezone validation.
  // The placeholder is never sent to the NLP provider.
  const context = parseNlpRequest({
    text: "buat tugas",
    timeZone: body.timeZone,
    locale: body.locale,
  });

  if (!context.ok) {
    return invalid(context.message);
  }

  return {
    ok: true,
    data: {
      text: body.text.trim(),
      timeZone: context.data.timeZone,
      locale: context.data.locale,
    },
  };
}

export function parseBatchConfirmRequest(
  input: unknown,
): Validation<BatchConfirmInput> {
  const body = record(input);

  if (!body || !known(body, ["items"])) {
    return invalid("Batch confirmation accepts only items");
  }

  if (
    !Array.isArray(body.items) ||
    body.items.length < 1 ||
    body.items.length > MAX_BATCH_ITEMS
  ) {
    return invalid("Select between 1 and 10 activities");
  }

  const seen = new Set<string>();
  const items: BatchConfirmItem[] = [];

  for (const value of body.items) {
    const item = record(value);

    if (
      !item ||
      !known(item, ["itemId", "overrides"]) ||
      !validInterpretationId(item.itemId)
    ) {
      return invalid("Invalid batch item");
    }

    const itemId = item.itemId.toLowerCase();

    if (seen.has(itemId)) {
      return invalid("Duplicate batch item ID");
    }

    const checked = parseConfirmRequest({
      overrides: item.overrides,
    });

    if (!checked.ok) {
      return invalid(checked.message);
    }

    seen.add(itemId);

    items.push({
      itemId,
      overrides: checked.data.overrides,
    });
  }

  // Stable ordering for canonical confirmation hashing.
  items.sort((a, b) =>
    a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0,
  );

  return {
    ok: true,
    data: { items },
  };
}

import { parseConfirmRequest, validInterpretationId } from "./nlp.validators.js";
import type { ConfirmOverrides, Validation } from "./nlp.validators.js";

export const MAX_V2_TEXT_LENGTH = 4096;
export const MAX_V2_ATTACHMENT_TEXT_LENGTH = 4096;
export type AttachmentReview = { attachmentId: string; extractedText: string };
const invalidControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type ConversationTurnAction = "message" | "confirm";

export interface ConversationConfirmInput {
  draftVersion: number;
  itemIds?: string[];
  overrides?: ConfirmOverrides;
  allowOverlap?: boolean;
}

export type ParsedConversationTurnRequest =
  | {
      conversationId: string | null;
      clientTurnId: string;
      action: "message";
      text?: string;
      timeZone?: string;
      locale?: string;
      attachmentIds?: string[];
      attachmentReviews?: AttachmentReview[];
    }
  | {
      conversationId: string;
      clientTurnId: string;
      action: "confirm";
      confirmation: ConversationConfirmInput;
    };

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOCALE_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

const invalid = <T>(message: string): Validation<T> => ({ ok: false, message });

const hasOnlyKeys = (obj: Record<string, unknown>, allowedKeys: readonly string[]): boolean =>
  Object.keys(obj).every((k) => allowedKeys.includes(k));

const isValidUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID_REGEX.test(v.trim());

const isValidTimeZone = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const tz = v.trim();
  if (!tz || tz.length > 80) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export function parseConversationTurnRequest(
  raw: unknown
): Validation<ParsedConversationTurnRequest> {
  const body = isRecord(raw) ? raw : null;
  if (!body) {
    return invalid("Request body must be a JSON object");
  }

  const allowedTopKeys = [
    "conversationId",
    "clientTurnId",
    "action",
    "text",
    "timeZone",
    "locale",
    "attachmentIds",
    "attachmentReviews",
    "confirmation",
  ] as const;

  if (!hasOnlyKeys(body, allowedTopKeys)) {
    return invalid("Request body contains unsupported fields");
  }

  if (!isValidUuid(body.clientTurnId)) {
    return invalid("clientTurnId must be a valid UUID");
  }
  const clientTurnId = body.clientTurnId.trim();

  if (body.action !== "message" && body.action !== "confirm") {
    return invalid("action must be either 'message' or 'confirm'");
  }

  if (body.action === "message") {
    if (body.confirmation !== undefined) {
      return invalid("confirmation is not allowed when action is 'message'");
    }

    let conversationId: string | null = null;
    if (body.conversationId !== undefined && body.conversationId !== null) {
      if (!isValidUuid(body.conversationId)) {
        return invalid("conversationId must be a UUID or null");
      }
      conversationId = body.conversationId.trim();
    }

    let attachmentIds: string[] | undefined;
    if (body.attachmentIds !== undefined) {
      if (!Array.isArray(body.attachmentIds) || body.attachmentIds.length > 10) {
        return invalid("attachmentIds must be an array of up to 10 UUIDs");
      }
      const parsedAttachments: string[] = [];
      for (const item of body.attachmentIds) {
        if (!isValidUuid(item)) {
          return invalid("Each item in attachmentIds must be a valid UUID");
        }
        parsedAttachments.push(item.trim());
      }
      attachmentIds = parsedAttachments;
    }

    let text: string | undefined;
    if (body.text !== undefined) {
      if (typeof body.text !== "string") {
        return invalid("text must be a string");
      }
      const trimmed = body.text.trim();
      if (!trimmed && (!attachmentIds || attachmentIds.length === 0)) {
        return invalid("text is required when attachmentIds is empty");
      }
      if (trimmed.length > MAX_V2_TEXT_LENGTH || invalidControl.test(trimmed)) {
        return invalid("text must contain 1-4096 characters and no unsupported control characters");
      }
      if (trimmed) {
        text = trimmed;
      }
    } else if (!attachmentIds || attachmentIds.length === 0) {
      return invalid("text or attachmentIds is required when action is 'message'");
    }

    let attachmentReviews: AttachmentReview[] | undefined;
    if (body.attachmentReviews !== undefined) {
      if (!Array.isArray(body.attachmentReviews) || !body.attachmentReviews.length || body.attachmentReviews.length > 10) {
        return invalid("attachmentReviews must contain 1-10 reviewed attachments");
      }
      const ids = new Set((attachmentIds ?? []).map(id => id.toLowerCase()));
      const reviewed = new Set<string>();
      let total = 0;
      attachmentReviews = [];
      for (const item of body.attachmentReviews) {
        if (!isRecord(item) || !hasOnlyKeys(item, ["attachmentId", "extractedText"]) || !isValidUuid(item.attachmentId) || typeof item.extractedText !== "string") {
          return invalid("Each attachment review requires attachmentId and extractedText");
        }
        const id = item.attachmentId.trim().toLowerCase();
        const text = item.extractedText.trim();
        total += text.length;
        if (!ids.has(id) || reviewed.has(id) || !text || total > MAX_V2_ATTACHMENT_TEXT_LENGTH || invalidControl.test(text)) {
          return invalid("Reviewed attachments must be distinct, belong to attachmentIds, and contain 1-4096 combined characters");
        }
        reviewed.add(id);
        attachmentReviews.push({ attachmentId: id, extractedText: text });
      }
    }

    let timeZone: string | undefined;
    if (body.timeZone !== undefined) {
      if (!isValidTimeZone(body.timeZone)) {
        return invalid("timeZone must be a valid IANA timezone");
      }
      timeZone = body.timeZone.trim();
    }

    let locale: string | undefined;
    if (body.locale !== undefined) {
      if (
        typeof body.locale !== "string" ||
        !LOCALE_REGEX.test(body.locale.trim()) ||
        body.locale.trim().length > 20
      ) {
        return invalid("locale must be a valid BCP-47 locale tag");
      }
      locale = body.locale.trim();
    }

    return {
      ok: true,
      data: {
        conversationId,
        clientTurnId,
        action: "message",
        ...(text !== undefined ? { text } : {}),
        ...(timeZone !== undefined ? { timeZone } : {}),
        ...(locale !== undefined ? { locale } : {}),
        ...(attachmentIds !== undefined ? { attachmentIds } : {}),
        ...(attachmentReviews !== undefined ? { attachmentReviews } : {}),
      },
    };
  }

  // action === "confirm"
  if (!isValidUuid(body.conversationId)) {
    return invalid("conversationId UUID is required when action is 'confirm'");
  }
  const conversationId = body.conversationId.trim();

  if (
    body.text !== undefined ||
    body.timeZone !== undefined ||
    body.locale !== undefined ||
    body.attachmentIds !== undefined ||
    body.attachmentReviews !== undefined
  ) {
    return invalid("text, timeZone, locale, attachmentIds and attachmentReviews are not allowed on 'confirm'");
  }

  const conf = isRecord(body.confirmation) ? body.confirmation : null;
  if (!conf) {
    return invalid("confirmation object is required when action is 'confirm'");
  }

  if (!hasOnlyKeys(conf, ["draftVersion", "itemIds", "overrides", "allowOverlap"])) {
    return invalid("confirmation contains unsupported fields");
  }

  if (
    typeof conf.draftVersion !== "number" ||
    !Number.isInteger(conf.draftVersion) ||
    conf.draftVersion < 1
  ) {
    return invalid("confirmation.draftVersion must be a positive integer");
  }

  let itemIds: string[] | undefined;
  if (conf.itemIds !== undefined) {
    if (!Array.isArray(conf.itemIds) || conf.itemIds.length === 0 || conf.itemIds.length > 20) {
      return invalid("confirmation.itemIds must be a non-empty array of up to 20 IDs");
    }
    const parsedIds: string[] = [];
    for (const id of conf.itemIds) {
      if (typeof id !== "string" || !id.trim() || id.trim().length > 64) {
        return invalid("Each itemId in confirmation.itemIds must be a valid non-empty string");
      }
      parsedIds.push(id.trim());
    }
    itemIds = parsedIds;
  }

  let overrides: ConfirmOverrides | undefined;
  if (conf.overrides !== undefined) {
    const parsedOverrides = parseConfirmRequest({ overrides: conf.overrides });
    if (!parsedOverrides.ok) {
      return invalid(parsedOverrides.message);
    }
    overrides = parsedOverrides.data.overrides;
  }

  let allowOverlap: boolean | undefined;
  if (conf.allowOverlap !== undefined) {
    if (typeof conf.allowOverlap !== "boolean") {
      return invalid("confirmation.allowOverlap must be a boolean");
    }
    allowOverlap = conf.allowOverlap;
  }

  return {
    ok: true,
    data: {
      conversationId,
      clientTurnId,
      action: "confirm",
      confirmation: {
        draftVersion: conf.draftVersion,
        ...(itemIds !== undefined ? { itemIds } : {}),
        ...(overrides !== undefined ? { overrides } : {}),
        ...(allowOverlap !== undefined ? { allowOverlap } : {}),
      },
    },
  };
}

export { validInterpretationId };

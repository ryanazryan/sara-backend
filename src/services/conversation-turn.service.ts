import crypto from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { reviseDraft, pointConflicts, suggestConflictOptions } from "./conversation-draft.service.js";
import type { ConversationDraft, BusyActivity } from "./conversation-draft.service.js";
import type { ParsedConversationTurnRequest } from "../validators/conversation-turn.validators.js";
import type { ConfirmOverrides } from "../validators/nlp.validators.js";

export type TurnResponseStatus =
  | "draft_ready"
  | "needs_clarification"
  | "awaiting_confirmation"
  | "saved"
  | "informational"
  | "unsupported";

export interface TurnDraftPayload {
  id: string;
  version: number;
  state: "READY" | "NEEDS_CLARIFICATION" | "CONFIRMED" | "EXPIRED" | "SUPERSEDED";
  structuredDraft: ConversationDraft;
  missingFields: string[];
  issues: string[];
  conflictWarning?: {
    hasConflict: boolean;
    conflictingActivities: BusyActivity[];
    suggestions: Array<{ waktuMulai: string; reminderTriggerAt: string | null }>;
  };
  expiresAt?: string;
}

export interface ConversationTurnResponse {
  conversationId: string;
  turnId: string;
  replayed?: boolean;
  reply: string;
  status: TurnResponseStatus;
  draft: TurnDraftPayload | null;
  items: unknown[];
  saved: unknown[];
  serverTime: string;
}

export type LlmTurnIntent = "create" | "revise" | "clarify" | "chat" | "unsupported";

export interface LlmDraftPatch {
  namaAktivitas?: string | null;
  waktuMulai?: string | null;
  reminderTriggerAt?: string | null;
  idKegiatan?: number | null;
  catatan?: string | null;
}

export interface LlmTypedEnvelope {
  reply: string;
  intent: LlmTurnIntent;
  draftPatch?: LlmDraftPatch | null;
  newDraft?: Partial<ConversationDraft> | null;
}

export interface TurnRuntimeDeps {
  withTransaction: <T>(fn: (conn: PoolConnection) => Promise<T>) => Promise<T>;
  lockScheduleOwner: (conn: PoolConnection, idPengguna: number) => Promise<void>;
  callBoundedTurnLlm: (input: {
    timeZone: string;
    referenceNowIso: string;
    recentMessages: Array<{ role: "USER" | "ASSISTANT"; text: string }>;
    activeDraft: {
      id: string;
      version: number;
      state: string;
      structuredDraft: ConversationDraft;
      missingFields: string[];
    } | null;
    userText: string;
    attachmentSummaries: string[];
  }) => Promise<LlmTypedEnvelope>;
  listBusyActivities: (conn: PoolConnection, idPengguna: number) => Promise<BusyActivity[]>;
  persistConfirmedActivity: (
    conn: PoolConnection,
    params: {
      idPengguna: number;
      draft: ConversationDraft;
      idConversation: string;
      idInterpretation: string;
      draftVersion: number;
      allowOverlap: boolean;
    }
  ) => Promise<unknown>;
}

const MAX_RECENT_MESSAGES = 6;
const DRAFT_TTL_MINUTES = 15;

export function computeRequestHash(payload: ParsedConversationTurnRequest): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function parseAndValidateLlmEnvelope(raw: unknown): LlmTypedEnvelope | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.reply !== "string" || !obj.reply.trim()) return null;

  const validIntents: readonly LlmTurnIntent[] = [
    "create",
    "revise",
    "clarify",
    "chat",
    "unsupported",
  ];
  if (typeof obj.intent !== "string" || !validIntents.includes(obj.intent as LlmTurnIntent)) {
    return null;
  }

  let draftPatch: LlmDraftPatch | null | undefined;
  if (obj.draftPatch !== undefined && obj.draftPatch !== null) {
    if (typeof obj.draftPatch !== "object" || Array.isArray(obj.draftPatch)) return null;
    const p = obj.draftPatch as Record<string, unknown>;
    draftPatch = {
      ...(p.namaAktivitas !== undefined
        ? { namaAktivitas: typeof p.namaAktivitas === "string" ? p.namaAktivitas : null }
        : {}),
      ...(p.waktuMulai !== undefined
        ? { waktuMulai: typeof p.waktuMulai === "string" ? p.waktuMulai : null }
        : {}),
      ...(p.reminderTriggerAt !== undefined
        ? {
            reminderTriggerAt:
              typeof p.reminderTriggerAt === "string" ? p.reminderTriggerAt : null,
          }
        : {}),
      ...(p.idKegiatan !== undefined
        ? { idKegiatan: typeof p.idKegiatan === "number" ? p.idKegiatan : null }
        : {}),
      ...(p.catatan !== undefined
        ? { catatan: typeof p.catatan === "string" ? p.catatan : null }
        : {}),
    };
  } else {
    draftPatch = null;
  }

  let newDraft: Partial<ConversationDraft> | null | undefined;
  if (obj.newDraft !== undefined && obj.newDraft !== null) {
    if (typeof obj.newDraft !== "object" || Array.isArray(obj.newDraft)) return null;
    newDraft = obj.newDraft as Partial<ConversationDraft>;
  } else {
    newDraft = null;
  }

  return {
    reply: obj.reply.trim().slice(0, 1000),
    intent: obj.intent as LlmTurnIntent,
    draftPatch,
    newDraft,
  };
}

function toOverridesFromPatch(patch?: LlmDraftPatch | null): ConfirmOverrides {
  if (!patch) return {};
  const out: ConfirmOverrides = {};
  if (typeof patch.namaAktivitas === "string" && patch.namaAktivitas.trim()) {
    out.namaAktivitas = patch.namaAktivitas.trim();
  }
  if (typeof patch.waktuMulai === "string" && patch.waktuMulai.trim()) {
    out.waktuMulai = patch.waktuMulai.trim();
  }
  if (patch.reminderTriggerAt === null || typeof patch.reminderTriggerAt === "string") {
    out.reminderTriggerAt = patch.reminderTriggerAt;
  }
  if (typeof patch.idKegiatan === "number") {
    out.idKegiatan = patch.idKegiatan;
  }
  if (patch.catatan === null || typeof patch.catatan === "string") {
    out.catatan = patch.catatan;
  }
  return out;
}

function toSqlDatetime6(isoOrDate: string | Date): string { const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate; return d.toISOString().replace("T", " ").replace("Z", ""); }
function parseSqlUtcMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const trimmed = value.trim();
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    const normalized = hasTz ? trimmed : trimmed.replace(" ", "T") + "Z";
    return new Date(normalized).getTime();
  }
  return new Date(String(value)).getTime();
}

export async function executeConversationTurn(
  deps: TurnRuntimeDeps,
  idPengguna: number,
  parsed: ParsedConversationTurnRequest
): Promise<ConversationTurnResponse> {
  const requestHash = computeRequestHash(parsed);
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();

  return deps.withTransaction(async (conn) => {
    await deps.lockScheduleOwner(conn, idPengguna);

    // 1. Idempotency check per (idPengguna, clientTurnId)
    const [existingRows] = await conn.query<any[]>(
      `SELECT idTurn, idConversation, requestHash, responseJson
         FROM ai_conversation_turns
        WHERE idPengguna = ? AND clientTurnId = ?
        LIMIT 1`,
      [idPengguna, parsed.clientTurnId]
    );

    if (existingRows.length > 0) {
      const row = existingRows[0];
      if (row.requestHash !== requestHash) {
        const err = new Error("clientTurnId already used with a different payload");
        (err as any).code = "TURN_CONFLICT";
        (err as any).statusCode = 409;
        throw err;
      }
      const savedPayload =
        typeof row.responseJson === "string" ? JSON.parse(row.responseJson) : row.responseJson;
      return {
        ...savedPayload,
        replayed: true,
      } as ConversationTurnResponse;
    }

    const turnId = crypto.randomUUID();
    const timeZone = parsed.action === "message" ? (parsed.timeZone ?? "Asia/Jakarta") : "Asia/Jakarta";

    // 2. Load or create conversation thread
    let conversationId = parsed.conversationId;
    if (!conversationId) {
      if (parsed.action === "confirm") {
        const err = new Error("conversationId is required for confirm");
        (err as any).statusCode = 400;
        throw err;
      }
      conversationId = crypto.randomUUID();
      const title = (parsed.text ?? "Percakapan Jadwal").slice(0, 100);
      await conn.query(
        `INSERT INTO ai_conversations
           (idConversation, idPengguna, title, timeZone, activeInterpretationId, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, NULL, NOW(6), NOW(6))`,
        [conversationId, idPengguna, title, timeZone]
      );
    } else {
      const [convRows] = await conn.query<any[]>(
        `SELECT idConversation, timeZone, activeInterpretationId
           FROM ai_conversations
          WHERE idConversation = ? AND idPengguna = ?
          FOR UPDATE`,
        [conversationId, idPengguna]
      );
      if (convRows.length === 0) {
        const err = new Error("Conversation not found");
        (err as any).code = "CONVERSATION_NOT_FOUND";
        (err as any).statusCode = 404;
        throw err;
      }
    }

    // Load active draft if present
    let activeDraftRow: any | null = null;
    const [convStateRows] = await conn.query<any[]>(
      `SELECT timeZone, activeInterpretationId
         FROM ai_conversations
        WHERE idConversation = ? AND idPengguna = ?`,
      [conversationId, idPengguna]
    );
    const activeTimeZone: string =
      (parsed.action === "message" && parsed.timeZone) ||
      convStateRows[0]?.timeZone ||
      "Asia/Jakarta";
    const activeInterpId: string | null = convStateRows[0]?.activeInterpretationId ?? null;

    if (activeInterpId) {
      const [draftRows] = await conn.query<any[]>(
        `SELECT idInterpretation, idPengguna, intent, state, draftVersion,
                  structuredDraft, missingFields, issues, timeZone,
                  DATE_FORMAT(referenceAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS referenceAt,
                  DATE_FORMAT(expiresAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
                  DATE_FORMAT(supersededAt, '%Y-%m-%dT%H:%i:%s.%fZ') AS supersededAt,
                  resultJson
           FROM nlp_interpretations
          WHERE idInterpretation = ? AND idPengguna = ?
          FOR UPDATE`,
        [activeInterpId, idPengguna]
      );
      if (draftRows.length > 0) {
        activeDraftRow = draftRows[0];
      }
    }

    // 3. Handle action === "confirm" (deterministic, no LLM)
    if (parsed.action === "confirm") {
      if (!activeDraftRow) {
        const err = new Error("No active draft to confirm");
        (err as any).code = "DRAFT_NOT_FOUND";
        (err as any).statusCode = 409;
        throw err;
      }

      const currentVersion = Number(activeDraftRow.draftVersion ?? 1);
      if (parsed.confirmation.draftVersion !== currentVersion) {
        const err = new Error("Draft version is stale");
        (err as any).code = "STALE_DRAFT";
        (err as any).statusCode = 409;
        throw err;
      }

      if (activeDraftRow.supersededAt || activeDraftRow.state !== "READY") {
        const err = new Error("Draft is not in a confirmable state");
        (err as any).code = "DRAFT_NOT_CONFIRMABLE";
        (err as any).statusCode = 409;
        throw err;
      }

      if (activeDraftRow.expiresAt && parseSqlUtcMs(activeDraftRow.expiresAt) <= nowDate.getTime()) {
        const err = new Error("Draft has expired");
        (err as any).code = "DRAFT_EXPIRED";
        (err as any).statusCode = 409;
        throw err;
      }

      let finalDraft: ConversationDraft =
        typeof activeDraftRow.structuredDraft === "string"
          ? JSON.parse(activeDraftRow.structuredDraft)
          : activeDraftRow.structuredDraft;

      if (parsed.confirmation.overrides && Object.keys(parsed.confirmation.overrides).length > 0) {
        const revised = reviseDraft(finalDraft, [], parsed.confirmation.overrides, nowDate.getTime());
        if (revised.state !== "READY") {
          const err = new Error(revised.issues.join("; ") || "Draft needs clarification");
          (err as any).code = "DRAFT_INCOMPLETE";
          (err as any).statusCode = 400;
          throw err;
        }
        finalDraft = revised.structuredDraft;
      }

      const allowOverlap = Boolean(parsed.confirmation.allowOverlap);
      const savedEntity = await deps.persistConfirmedActivity(conn, {
        idPengguna,
        draft: finalDraft,
        idConversation: conversationId,
        idInterpretation: activeDraftRow.idInterpretation,
        draftVersion: currentVersion,
        allowOverlap,
      });

      await conn.query(
        `UPDATE nlp_interpretations
            SET state = 'CONFIRMED', structuredDraft = ?
          WHERE idInterpretation = ? AND idPengguna = ?`,
        [JSON.stringify(finalDraft), activeDraftRow.idInterpretation, idPengguna]
      );

      const responsePayload: ConversationTurnResponse = {
        conversationId,
        turnId,
        reply: `Jadwal "${finalDraft.namaAktivitas}" berhasil disimpan.`,
        status: "saved",
        draft: {
          id: activeDraftRow.idInterpretation,
          version: currentVersion,
          state: "CONFIRMED",
          structuredDraft: finalDraft,
          missingFields: [],
          issues: [],
        },
        items: [],
        saved: [savedEntity],
        serverTime: nowIso,
      };

      await conn.query(
        `INSERT INTO ai_conversation_turns
           (idTurn, idPengguna, idConversation, clientTurnId, action, requestHash, responseJson, createdAt)
         VALUES (?, ?, ?, ?, 'confirm', ?, ?, NOW(6))`,
        [turnId, idPengguna, conversationId, parsed.clientTurnId, requestHash, JSON.stringify(responsePayload)]
      );

      return responsePayload;
    }

    // 4. Handle action === "message" (bounded context + typed envelope + deterministic router)
    const [msgRows] = await conn.query<any[]>(
      `SELECT role, contentJson
         FROM ai_conversation_messages
        WHERE idConversation = ?
        ORDER BY idMessage DESC
        LIMIT ?`,
      [conversationId, MAX_RECENT_MESSAGES]
    );

    const recentMessages = msgRows
      .reverse()
      .map((m) => {
        const parsedContent =
          typeof m.contentJson === "string" ? JSON.parse(m.contentJson) : m.contentJson;
        const textVal =
          typeof parsedContent === "string"
            ? parsedContent
            : typeof parsedContent?.text === "string"
              ? parsedContent.text
              : typeof parsedContent?.reply === "string"
                ? parsedContent.reply
                : JSON.stringify(parsedContent);
        return {
          role: m.role === "ASSISTANT" ? ("ASSISTANT" as const) : ("USER" as const),
          text: String(textVal).slice(0, 500),
        };
      });

    const parsedActiveStructured: ConversationDraft | null = activeDraftRow?.structuredDraft
      ? typeof activeDraftRow.structuredDraft === "string"
        ? JSON.parse(activeDraftRow.structuredDraft)
        : activeDraftRow.structuredDraft
      : null;

    const parsedMissingFields: string[] = activeDraftRow?.missingFields
      ? typeof activeDraftRow.missingFields === "string"
        ? JSON.parse(activeDraftRow.missingFields)
        : activeDraftRow.missingFields
      : [];

    const rawLlm = await deps.callBoundedTurnLlm({
      timeZone: activeTimeZone,
      referenceNowIso: nowIso,
      recentMessages,
      activeDraft:
        activeDraftRow && parsedActiveStructured
          ? {
              id: activeDraftRow.idInterpretation,
              version: Number(activeDraftRow.draftVersion ?? 1),
              state: String(activeDraftRow.state ?? "NEEDS_CLARIFICATION"),
              structuredDraft: parsedActiveStructured,
              missingFields: parsedMissingFields,
            }
          : null,
      userText: parsed.text ?? "",
      attachmentSummaries: parsed.attachmentIds ?? [],
    });

    const envelope = parseAndValidateLlmEnvelope(rawLlm);
    if (!envelope) {
      const fallbackResponse: ConversationTurnResponse = {
        conversationId,
        turnId,
        reply: "Maaf, saya belum bisa memproses format respons saat ini. Bisa ulangi dengan detail waktu dan nama aktivitasnya?",
        status: "unsupported",
        draft: null,
        items: [],
        saved: [],
        serverTime: nowIso,
      };

      await conn.query(
        `INSERT INTO ai_conversation_turns
           (idTurn, idPengguna, idConversation, clientTurnId, action, requestHash, responseJson, createdAt)
         VALUES (?, ?, ?, ?, 'message', ?, ?, NOW(6))`,
        [turnId, idPengguna, conversationId, parsed.clientTurnId, requestHash, JSON.stringify(fallbackResponse)]
      );

      return fallbackResponse;
    }

    let nextDraftPayload: TurnDraftPayload | null = null;
    let status: TurnResponseStatus = "informational";

    const canReviseCurrent =
      Boolean(activeDraftRow && parsedActiveStructured) &&
      !activeDraftRow?.supersededAt &&
      activeDraftRow?.state !== "CONFIRMED" &&
      (!activeDraftRow?.expiresAt || parseSqlUtcMs(activeDraftRow.expiresAt) > nowDate.getTime());

    if (envelope.intent === "revise" || envelope.intent === "clarify") {
      if (canReviseCurrent && parsedActiveStructured) {
        const overrides = toOverridesFromPatch(envelope.draftPatch);
        const revised = reviseDraft(
          parsedActiveStructured,
          parsedMissingFields,
          overrides,
          nowDate.getTime()
        );
        const nextVersion = Number(activeDraftRow.draftVersion ?? 1) + 1;
        const newInterpId = crypto.randomUUID();
        const expiresAt = new Date(nowDate.getTime() + DRAFT_TTL_MINUTES * 60_000).toISOString();

        await conn.query(
          `UPDATE nlp_interpretations
              SET supersededAt = NOW(6)
            WHERE idInterpretation = ? AND idPengguna = ?`,
          [activeDraftRow.idInterpretation, idPengguna]
        );

        await conn.query(
          `INSERT INTO nlp_interpretations
             (idInterpretation, idPengguna, intent, state, draftVersion, structuredDraft, missingFields, issues, timeZone, referenceAt, expiresAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newInterpId,
            idPengguna,
            "CREATE_ACTIVITY",
            revised.state,
            nextVersion,
            JSON.stringify(revised.structuredDraft),
            JSON.stringify(revised.missingFields),
            JSON.stringify(revised.issues ?? []),
            timeZone,
            toSqlDatetime6(nowDate.toISOString()),
            toSqlDatetime6(expiresAt),
          ]
        );

        await conn.query(
          `UPDATE ai_conversations
              SET activeInterpretationId = ?, updatedAt = NOW(6)
            WHERE idConversation = ? AND idPengguna = ?`,
          [newInterpId, conversationId, idPengguna]
        );

        let conflictWarning: TurnDraftPayload["conflictWarning"] | undefined;
        if (revised.state === "READY" && revised.structuredDraft.waktuMulai) {
          const busy = await deps.listBusyActivities(conn, idPengguna);
          const conflicts = pointConflicts(busy, Date.parse(revised.structuredDraft.waktuMulai));
          if (conflicts.length > 0) {
            conflictWarning = {
              hasConflict: true,
              conflictingActivities: conflicts,
              suggestions: suggestConflictOptions(
                busy,
                revised.structuredDraft.waktuMulai,
                revised.structuredDraft.reminderTriggerAt,
                nowDate.getTime()
              ),
            };
          }
        }

        status = revised.state === "READY" ? "draft_ready" : "needs_clarification";
        nextDraftPayload = {
          id: newInterpId,
          version: nextVersion,
          state: revised.state,
          structuredDraft: revised.structuredDraft,
          missingFields: revised.missingFields,
          issues: revised.issues,
          ...(conflictWarning ? { conflictWarning } : {}),
          expiresAt,
        };
      } else {
        status = "informational";
      }
    } else if (envelope.intent === "create" && envelope.newDraft) {
      const baseDraft: ConversationDraft = {
        namaAktivitas:
          typeof envelope.newDraft.namaAktivitas === "string"
            ? envelope.newDraft.namaAktivitas.trim()
            : "",
        waktuMulai:
          typeof envelope.newDraft.waktuMulai === "string" ? envelope.newDraft.waktuMulai : null,
        reminderTriggerAt:
          typeof envelope.newDraft.reminderTriggerAt === "string"
            ? envelope.newDraft.reminderTriggerAt
            : null,
        idKegiatan:
          typeof envelope.newDraft.idKegiatan === "number" ? envelope.newDraft.idKegiatan : null,
        catatan:
          typeof envelope.newDraft.catatan === "string" ? envelope.newDraft.catatan : null,
      };

      const initialMissing: string[] = [];
      if (!baseDraft.namaAktivitas || !/[\p{L}\p{N}]/u.test(baseDraft.namaAktivitas)) {
        initialMissing.push("namaAktivitas");
      }
      if (!baseDraft.waktuMulai) {
        initialMissing.push("waktuMulai");
      }

      const evaluated = reviseDraft(baseDraft, initialMissing, {}, nowDate.getTime());
      const nextVersion = activeDraftRow ? Number(activeDraftRow.draftVersion ?? 1) + 1 : 1;
      const newInterpId = crypto.randomUUID();
      const expiresAt = new Date(nowDate.getTime() + DRAFT_TTL_MINUTES * 60_000).toISOString();

      if (activeDraftRow && !activeDraftRow.supersededAt && activeDraftRow.state !== "CONFIRMED") {
        await conn.query(
          `UPDATE nlp_interpretations
              SET supersededAt = NOW(6)
            WHERE idInterpretation = ? AND idPengguna = ?`,
          [activeDraftRow.idInterpretation, idPengguna]
        );
      }

      await conn.query(
        `INSERT INTO nlp_interpretations
           (idInterpretation, idPengguna, intent, state, draftVersion, structuredDraft, missingFields, issues, timeZone, referenceAt, expiresAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newInterpId,
          idPengguna,
          "CREATE_ACTIVITY",
          evaluated.state,
          nextVersion,
          JSON.stringify(evaluated.structuredDraft),
          JSON.stringify(evaluated.missingFields),
          JSON.stringify(evaluated.issues ?? []),
          timeZone,
          toSqlDatetime6(nowDate.toISOString()),
          toSqlDatetime6(expiresAt),
        ]
      );

      await conn.query(
        `UPDATE ai_conversations
            SET activeInterpretationId = ?, updatedAt = NOW(6)
          WHERE idConversation = ? AND idPengguna = ?`,
        [newInterpId, conversationId, idPengguna]
      );

      let conflictWarning: TurnDraftPayload["conflictWarning"] | undefined;
      if (evaluated.state === "READY" && evaluated.structuredDraft.waktuMulai) {
        const busy = await deps.listBusyActivities(conn, idPengguna);
        const conflicts = pointConflicts(busy, Date.parse(evaluated.structuredDraft.waktuMulai));
        if (conflicts.length > 0) {
          conflictWarning = {
            hasConflict: true,
            conflictingActivities: conflicts,
            suggestions: suggestConflictOptions(
              busy,
              evaluated.structuredDraft.waktuMulai,
              evaluated.structuredDraft.reminderTriggerAt,
              nowDate.getTime()
            ),
          };
        }
      }

      status = evaluated.state === "READY" ? "draft_ready" : "needs_clarification";
      nextDraftPayload = {
        id: newInterpId,
        version: nextVersion,
        state: evaluated.state,
        structuredDraft: evaluated.structuredDraft,
        missingFields: evaluated.missingFields,
        issues: evaluated.issues,
        ...(conflictWarning ? { conflictWarning } : {}),
        expiresAt,
      };
    } else if (envelope.intent === "unsupported") {
      status = "unsupported";
    } else {
      status = "informational";
    }

    if (parsed.text) {
      await conn.query(
        `INSERT INTO ai_conversation_messages (idConversation, role, contentJson, createdAt)
         VALUES (?, 'USER', ?, NOW(6))`,
        [conversationId, JSON.stringify({ text: parsed.text })]
      );
    }

    await conn.query(
      `INSERT INTO ai_conversation_messages (idConversation, role, contentJson, createdAt)
       VALUES (?, 'ASSISTANT', ?, NOW(6))`,
      [conversationId, JSON.stringify({ reply: envelope.reply, status, draftVersion: nextDraftPayload?.version ?? null })]
    );

    const responsePayload: ConversationTurnResponse = {
      conversationId,
      turnId,
      reply: envelope.reply,
      status,
      draft: nextDraftPayload,
      items: [],
      saved: [],
      serverTime: nowIso,
    };

    await conn.query(
      `INSERT INTO ai_conversation_turns
         (idTurn, idPengguna, idConversation, clientTurnId, action, requestHash, responseJson, createdAt)
       VALUES (?, ?, ?, ?, 'message', ?, ?, NOW(6))`,
      [turnId, idPengguna, conversationId, parsed.clientTurnId, requestHash, JSON.stringify(responsePayload)]
    );

    return responsePayload;
  });
}

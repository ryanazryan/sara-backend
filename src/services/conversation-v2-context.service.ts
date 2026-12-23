import { validInterpretationId } from "../validators/conversation-turn.validators.js";

export const MAX_RECENT_MESSAGES = 12;
export const MAX_RECENT_CHARS = 16_384;
export type HistoryEntry = { role: string; content: Record<string, unknown> };

export function buildRecentContext(history: HistoryEntry[]) {
  // Most recent first, preserve a contiguous suffix of whole messages instead of cutting off dates or list items.
  const recent: Array<{role: string; text: string}> = [];
  let remaining = MAX_RECENT_CHARS;
  for (const entry of history.slice(0, MAX_RECENT_MESSAGES)) {
    const text = String(entry.content.text ?? entry.content.reply ?? "");
    if (text.length > remaining) break;
    remaining -= text.length;
    recent.unshift({role: entry.role, text});
  }
  return recent;
}

export function pendingAttachmentIds(history: HistoryEntry[]): string[] {
  const latest = history[0];
  // Only recover an attachment from an unfinished exchange. Never carry it across a saved/ready/unsupported result.
  if (latest?.role !== "ASSISTANT" || !["needs_clarification", "informational"].includes(String(latest.content.status))) return [];
  for (const entry of history.slice(0, MAX_RECENT_MESSAGES)) {
    if (entry.role === "ASSISTANT" && ["saved", "draft_ready", "awaiting_confirmation", "unsupported"].includes(String(entry.content.status))) break;
    if (entry.role !== "USER") continue;
    const ids = entry.content.attachmentIds;
    const previous = entry.content.contextAttachmentIds;
    const source = Array.isArray(ids) && ids.length ? ids : previous;
    if (Array.isArray(source) && source.length) return [...new Set(source.filter((id): id is string => typeof id === "string" && validInterpretationId(id)).map(id => id.toLowerCase()))].slice(0, 10);
  }
  return [];
}

/** Explicit null means the latest exchange has no current draft.
 * Missing metadata is retained for legacy conversations.
 */
export function referencesCurrentDraft(latest: HistoryEntry | undefined, version: number): boolean {
  if (latest?.role !== "ASSISTANT" || !Object.hasOwn(latest.content, "draftVersion")) return true;
  return latest.content.draftVersion === version;
}

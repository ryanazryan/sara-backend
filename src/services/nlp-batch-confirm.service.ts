import { createHash } from "node:crypto";
import { reviseDraft, type ConversationDraft } from "./conversation-draft.service.js";
import { overlaps } from "./schedule-conflict.service.js";
import type { BatchDraftItem } from "./nlp-batch.service.js";
import type { BatchConfirmInput } from "../validators/nlp-batch.validators.js";

export class BatchConfirmationError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message); this.name = "BatchConfirmationError";
  }
}
export type SelectedDraft = { itemId: string; structuredDraft: ConversationDraft };
export function confirmationHash(input: BatchConfirmInput): string {
  // Canonicalize both levels, even if callers construct the input themselves.
  const items = input.items.map(i => ({ itemId: i.itemId.toLowerCase(), overrides: Object.fromEntries(Object.entries(i.overrides).sort(([a],[b])=>a<b?-1:a>b?1:0)) }))
    .sort((a,b)=>a.itemId<b.itemId?-1:a.itemId>b.itemId?1:0);
  return createHash("sha256").update(JSON.stringify(items)).digest("hex");
}
export function prepareSelection(drafts: readonly BatchDraftItem[], input: BatchConfirmInput, now: number): SelectedDraft[] {
  if (input.items.length < 1 || input.items.length > 10 || new Set(input.items.map(i=>i.itemId)).size !== input.items.length) {
    throw new BatchConfirmationError(422,"INVALID_SELECTION","Select 1-10 unique batch items");
  }
  return input.items.map(item => {
    const original = drafts.find(d => d.itemId === item.itemId);
    if (!original) throw new BatchConfirmationError(422,"INVALID_SELECTION","Selected item does not belong to this batch");
    let revised: ReturnType<typeof reviseDraft>;
    try {
      revised = reviseDraft(original.structuredDraft, original.missingFields, item.overrides, now);
    } catch {
      throw new BatchConfirmationError(422,"INVALID_REVISION","Review activity time, name and reminder before confirming");
    }
    if (revised.state !== "READY" || revised.missingFields.length || (original.state !== "READY" && !original.missingFields.length)) {
      throw new BatchConfirmationError(409,"DRAFT_NOT_READY","Selected activity requires clarification");
    }
    return {itemId:item.itemId,structuredDraft:revised.structuredDraft};
  });
}
export function internalConflicts(items: readonly SelectedDraft[]): Record<string,string[]> {
  const result: Record<string,string[]> = Object.fromEntries(items.map(i=>[i.itemId,[]]));
  for (let i=0;i<items.length;i++) for(let j=i+1;j<items.length;j++) {
    const a=items[i], b=items[j];
    if (!a.structuredDraft.waktuMulai || !b.structuredDraft.waktuMulai) continue;
    const start=Date.parse(a.structuredDraft.waktuMulai), other=Date.parse(b.structuredDraft.waktuMulai);
    if (overlaps(start,start,other,other)) { result[a.itemId].push(b.itemId); result[b.itemId].push(a.itemId); }
  }
  return result;
}
export function ensureNoInternalConflicts(items: readonly SelectedDraft[]): void {
  if (Object.values(internalConflicts(items)).some(ids=>ids.length)) throw new BatchConfirmationError(409,"BATCH_INTERNAL_CONFLICT","Selected activities overlap; review selection or change times");
}

import { createHash, randomUUID } from "node:crypto";
import { parseConfirmRequest, validInterpretationId, type ConfirmOverrides } from "../validators/nlp.validators.js";
import type { ConversationDraft, BusyActivity } from "./conversation-draft.service.js";
import { pointConflicts, suggestConflictOptions } from "./conversation-draft.service.js";
import { internalConflicts } from "./nlp-batch-confirm.service.js";

export class TurnError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export function fail(status: number, code: string, message: string): never { throw new TurnError(status, code, message); }
export const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
export function known(v: Record<string, unknown>, keys: readonly string[]) { return Object.keys(v).every(k => keys.includes(k)); }
export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (record(v)) return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}
export const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
export const sqlDate = (v: string) => new Date(v).toISOString().slice(0, 19).replace("T", " ");
export const json = <T>(v: unknown): T => typeof v === "string" ? JSON.parse(v) as T : v as T;
export type Item = { itemId: string; structuredDraft: ConversationDraft; missingFields: string[]; issues: string[]; state: "READY" | "NEEDS_CLARIFICATION" };
export type ModelTurn = { reply: string; intent: "create" | "batch" | "revise" | "clarify" | "chat" | "unsupported"; newDraft?: unknown; newDrafts?: unknown; draftPatch?: unknown; itemId?: unknown };
export function checkedPatch(raw: unknown): ConfirmOverrides {
  const p = parseConfirmRequest({overrides: raw});
  if (!p.ok) fail(422, "INVALID_DRAFT", p.message);
  return p.data.overrides;
}
export function evaluate(d: ConversationDraft, now: number, id: string = randomUUID()): Item {
  const missingFields: string[] = [];
  if (!d.namaAktivitas.trim() || !/[\p{L}\p{N}]/u.test(d.namaAktivitas)) missingFields.push("namaAktivitas");
  if (!d.waktuMulai) missingFields.push("waktuMulai");
  if (d.waktuMulai && (!Number.isFinite(Date.parse(d.waktuMulai)) || Date.parse(d.waktuMulai) <= now || new Date(d.waktuMulai).getUTCFullYear() > 9999)) fail(422,"INVALID_START_TIME","Activity start must be a valid future time");
  if (d.reminderTriggerAt && (!d.waktuMulai || Date.parse(d.reminderTriggerAt) <= now || Date.parse(d.reminderTriggerAt) > Date.parse(d.waktuMulai))) fail(422,"INVALID_REMINDER","Reminder must be future and at or before activity start");
  return {itemId:id,structuredDraft:d,missingFields,issues:missingFields.map(f=>`Lengkapi ${f} sebelum menyimpan.`),state:missingFields.length?"NEEDS_CLARIFICATION":"READY"};
}
export function newItem(raw: unknown, now: number): Item {
  if (!record(raw) || !known(raw,["namaAktivitas","waktuMulai","reminderTriggerAt","idKegiatan","catatan"])) fail(422,"INVALID_DRAFT","Invalid model draft fields");
  const input = {...raw};
  if (input.namaAktivitas === null || input.namaAktivitas === "") delete input.namaAktivitas;
  const p=checkedPatch(input);
  // A partial draft may omit required scheduling facts; never infer them here.
  return evaluate({namaAktivitas:p.namaAktivitas??"",waktuMulai:p.waktuMulai??null,reminderTriggerAt:p.reminderTriggerAt??null,idKegiatan:p.idKegiatan??null,catatan:p.catatan??null},now);
}
export function reviseItem(item: Item, raw: unknown, now: number, preserveOffset: boolean): Item {
  const p=checkedPatch(raw);
  const old=item.structuredDraft;
  if (p.waktuMulai !== undefined && p.waktuMulai !== old.waktuMulai && p.reminderTriggerAt === undefined && old.reminderTriggerAt) {
    if (!preserveOffset) fail(422,"REMINDER_OVERRIDE_REQUIRED","Changing time requires an explicit reminder override or null");
    p.reminderTriggerAt = p.waktuMulai && old.waktuMulai ? new Date(Date.parse(p.waktuMulai) - (Date.parse(old.waktuMulai)-Date.parse(old.reminderTriggerAt))).toISOString() : null;
  }
  return evaluate({...old,...p},now,item.itemId);
}
export function parseModel(raw: unknown): ModelTurn {
  if (!record(raw) || !known(raw,["reply","intent","newDraft","newDrafts","draftPatch","itemId"]) || typeof raw.reply!=="string" || !raw.reply.trim() || raw.reply.length>1000 || !["create","batch","revise","clarify","chat","unsupported"].includes(String(raw.intent))) fail(502,"NLP_PROVIDER_RESPONSE","Invalid model response");
  const m=raw as ModelTurn;
  const populated=(v:unknown)=>v!==null&&v!==undefined;
  const create=m.intent==="create", batch=m.intent==="batch", revise=m.intent==="revise"||m.intent==="clarify";
  if (create!==populated(m.newDraft)||batch!==populated(m.newDrafts)||(!revise&&populated(m.draftPatch))||(!revise&&populated(m.itemId))) fail(502,"NLP_PROVIDER_RESPONSE","Inconsistent model intent and payload");
  if(create&&!record(m.newDraft)) fail(502,"NLP_PROVIDER_RESPONSE","Expected one draft");
  if(batch&&(!Array.isArray(m.newDrafts)||m.newDrafts.length<2||m.newDrafts.length>10)) fail(502,"NLP_PROVIDER_RESPONSE","Expected 2-10 drafts");
  if(revise&&populated(m.draftPatch)&&!record(m.draftPatch)) fail(502,"NLP_PROVIDER_RESPONSE","Invalid draft patch");
  if(populated(m.itemId)&&!validInterpretationId(m.itemId)) fail(502,"NLP_PROVIDER_RESPONSE","Invalid item reference");
  return m;
}
export function applyModel(m: ModelTurn, previous: Item[], now: number): Item[] | null {
  if (m.intent==="create") return [newItem(m.newDraft,now)];
  if (m.intent==="batch") return (m.newDrafts as unknown[]).map(x=>newItem(x,now));
  if ((m.intent==="revise"||m.intent==="clarify") && m.draftPatch!=null) {
    if (!previous.length) fail(409,"DRAFT_NOT_EDITABLE","Start a new draft");
    const target=previous.length===1&&m.itemId==null?previous[0].itemId:m.itemId;
    if(!previous.some(x=>x.itemId===target)) fail(422,"INVALID_SELECTION","Specify which draft item to revise");
    return previous.map(x=>x.itemId===target?reviseItem(x,m.draftPatch,now,true):x);
  }
  return null;
}
export function selectItems(items: Item[], ids: string[]|undefined, overrides: ConfirmOverrides|undefined, now: number): Item[] {
  if (items.length>1&&!ids?.length) fail(422,"INVALID_SELECTION","Select batch items explicitly");
  const selected=ids??items.map(i=>i.itemId);
  if(!selected.length||selected.length>10||new Set(selected).size!==selected.length||selected.some(id=>!items.some(i=>i.itemId===id))) fail(422,"INVALID_SELECTION","Unknown or duplicate selected item");
  if(selected.length>1&&overrides&&Object.keys(overrides).length) fail(422,"INVALID_SELECTION","Revise individual batch items before confirmation");
  const result=items.filter(i=>selected.includes(i.itemId)).map(i=>reviseItem(i,overrides??{},now,false));
  if(result.some(i=>i.state!=="READY")) fail(409,"DRAFT_NOT_READY","Complete selected drafts before saving");
  if(Object.values(internalConflicts(result)).some(x=>x.length)) fail(409,"BATCH_INTERNAL_CONFLICT","Selected activities overlap");
  return result;
}
export function previewItems(items: Item[], busy: BusyActivity[], now: number) {
  const internal=internalConflicts(items);
  return items.map(i=>{const d=i.structuredDraft;const start=d.waktuMulai;const conflicts=start?pointConflicts(busy,Date.parse(start)):[];
    return {...i,conflicts,conflictingItemIds:internal[i.itemId]??[],options:start?suggestConflictOptions(busy,start,d.reminderTriggerAt,now):[]};});
}
// Only standalone affirmative replies qualify; never treat a negative or a compound instruction as confirmation.
export const isAcknowledgement = (s: string) => /^(?:ok(?:e|ay)?|baik(?:lah)?|sip|siap|setuju|i?ya|y|yup|yep|yes|betul|benar|simpan(?: saja)?|lanjut(?:kan)?)[.!?]*$/i.test(s.trim());

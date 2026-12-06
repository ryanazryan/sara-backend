import { parseNlpRequest, parseConfirmRequest, validInterpretationId } from "./nlp.validators.js";
import type { ConfirmOverrides, ParseInput, Validation } from "./nlp.validators.js";
const record = (v: unknown): Record<string,unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : null;
const invalid = <T>(message: string): Validation<T> => ({ok:false,message});
const known = (v: Record<string,unknown>, keys:string[]) => Object.keys(v).every(k=>keys.includes(k));
export function parseConversationCreate(v: unknown): Validation<{title:string;timeZone:string}> {
  const b=record(v);
  if(!b || !known(b,["title","timeZone"]) || typeof b.title!=="string" || !b.title.trim() || b.title.length>100) return invalid("title must be 1-100 characters");
  const p=parseNlpRequest({text:"buat tugas",timeZone:b.timeZone});
  return p.ok?{ok:true,data:{title:b.title.trim(),timeZone:p.data.timeZone}}:invalid(p.message);
}
export function parseConversationMessage(v: unknown,timeZone:string): Validation<{expectedInterpretationId:string|null;input:ParseInput}> {
  const b=record(v);
  if(!b || !known(b,["expectedInterpretationId","text","catatan"]) || !(b.expectedInterpretationId===null||validInterpretationId(b.expectedInterpretationId))) return invalid("expectedInterpretationId (UUID or null) is required");
  const p=parseNlpRequest({text:b.text,timeZone,...(Object.hasOwn(b,"catatan")?{catatan:b.catatan}:{})});
  return p.ok?{ok:true,data:{expectedInterpretationId:b.expectedInterpretationId,input:p.data}}:invalid(p.message);
}
export function parseConversationRevision(v: unknown): Validation<{expectedInterpretationId:string;overrides:ConfirmOverrides}> {
  const b=record(v);
  if(!b || !known(b,["expectedInterpretationId","overrides"]) || !validInterpretationId(b.expectedInterpretationId)) return invalid("expectedInterpretationId UUID is required");
  const p=parseConfirmRequest({overrides:b.overrides});
  return p.ok&&Object.keys(p.data.overrides).length ? {ok:true,data:{expectedInterpretationId:b.expectedInterpretationId,overrides:p.data.overrides}}:invalid(p.ok?"At least one override is required":p.message);
}

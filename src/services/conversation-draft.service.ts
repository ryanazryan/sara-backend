import { overlaps, isBusyStatus } from "./schedule-conflict.service.js";
import type { ConfirmOverrides } from "../validators/nlp.validators.js";
import type { Draft } from "./nlp.service.js";
export type ConversationDraft = Omit<Draft,"idKegiatan"> & { idKegiatan: number | null };
export type RevisedDraft = { structuredDraft: ConversationDraft; missingFields: string[]; issues: string[]; state: "READY" | "NEEDS_CLARIFICATION" };
export function reviseDraft(original: ConversationDraft, missingFields: string[], overrides: ConfirmOverrides, now = Date.now()): RevisedDraft {
  const missing = new Set(missingFields);
  const draft = { ...original, ...overrides };
  const changedTime = overrides.waktuMulai !== undefined;
  const missingTime = missing.has("tanggal") || missing.has("waktuMulai");
  if (changedTime && (original.reminderTriggerAt !== null || missingTime) && overrides.reminderTriggerAt === undefined) {
    throw new Error("Set reminderTriggerAt explicitly (or null) when revising this time");
  }
  if (draft.waktuMulai !== null && (!Number.isFinite(Date.parse(draft.waktuMulai)) || Date.parse(draft.waktuMulai) <= now)) throw new Error("Activity time must be in the future");
  if (draft.reminderTriggerAt !== null && (!draft.waktuMulai || !Number.isFinite(Date.parse(draft.reminderTriggerAt)) || Date.parse(draft.reminderTriggerAt) <= now || Date.parse(draft.reminderTriggerAt) > Date.parse(draft.waktuMulai))) throw new Error("Reminder must be future and at or before activity start");
  if (overrides.namaAktivitas !== undefined && /[\p{L}\p{N}]/u.test(draft.namaAktivitas) && draft.namaAktivitas.trim().length <= 200) missing.delete("namaAktivitas");
  if (!draft.namaAktivitas.trim() || draft.namaAktivitas.trim().length > 200 || !/[\p{L}\p{N}]/u.test(draft.namaAktivitas)) missing.add("namaAktivitas");
  if (changedTime && draft.waktuMulai !== null) { missing.delete("tanggal"); missing.delete("waktuMulai"); }
  const fields = [...missing];
  return { structuredDraft: draft, missingFields: fields, issues: fields.map(f => `Konfirmasi field ${f} sebelum menyimpan aktivitas.`), state: fields.length ? "NEEDS_CLARIFICATION" : "READY" };
}
export type BusyActivity = { idAktivitas: number; namaAktivitas: string; waktuMulai: string; waktuSelesai: string | null; status: string };
export function pointConflicts(rows: BusyActivity[], instant: number): BusyActivity[] {
  return rows.filter(row => {
    if (!isBusyStatus(row.status)) return false;
    const start = Date.parse(row.waktuMulai), end = row.waktuSelesai === null ? start : Date.parse(row.waktuSelesai);
    return overlaps(instant, instant, start, end);
  });
}
// Drafts without a duration reserve the default occupancy for conflict checks. Alternatives are advisory.
export function suggestConflictOptions(rows: BusyActivity[], start: string, reminder: string | null, now = Date.now()) {
  const at = Date.parse(start), offset = reminder === null ? null : at - Date.parse(reminder);
  if (!Number.isFinite(at) || (offset !== null && (!Number.isFinite(offset) || offset < 0))) return [];
  const options: Array<{ waktuMulai: string; reminderTriggerAt: string | null }> = [];
  for (let i=1; i<=96 && options.length<5; i++) {
    const candidate = at + i * 30 * 60_000;
    const trigger = offset === null ? null : candidate-offset;
    if (candidate <= now || (trigger !== null && trigger <= now) || pointConflicts(rows,candidate).length) continue;
    options.push({ waktuMulai: new Date(candidate).toISOString().slice(0,19)+"Z", reminderTriggerAt: trigger === null ? null : new Date(trigger).toISOString().slice(0,19)+"Z" });
  }
  return options;
}

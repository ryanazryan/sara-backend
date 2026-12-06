// Shared occupancy rule: half-open interval; missing/zero duration occupies 15 minutes.
export const DEFAULT_ACTIVITY_MINUTES = 15;
export const busyEndSql = "CASE WHEN waktuSelesai > waktuMulai THEN waktuSelesai ELSE DATE_ADD(waktuMulai, INTERVAL 15 MINUTE) END";
export const busyStatusSql = "status NOT IN ('DONE','CANCELLED')";
export function effectiveEnd(start: number, end: number): number {
  return Number.isFinite(end) && end > start ? end : start + DEFAULT_ACTIVITY_MINUTES * 60000;
}
export function overlaps(start: number, end: number, otherStart: number, otherEnd: number): boolean {
  return Number.isFinite(start) && Number.isFinite(otherStart) && start < effectiveEnd(otherStart, otherEnd) && otherStart < effectiveEnd(start, end);
}
export function isBusyStatus(status: string): boolean { return !['DONE','CANCELLED'].includes(status.trim().toUpperCase()); }

import type { PoolConnection } from "mysql2/promise";

export const ACTIVITY_STATUSES = ["TO DO", "IN PROGRESS", "DONE", "CANCELLED"] as const;
export type ActivityStatus = typeof ACTIVITY_STATUSES[number];
export function isActivityStatus(value: unknown): value is ActivityStatus {
  return typeof value === "string" && (ACTIVITY_STATUSES as readonly string[]).includes(value);
}
export function isTerminalActivity(value: string): boolean {
  const status = value.trim().toUpperCase();
  return status === "DONE" || status === "CANCELLED";
}
// Existing noncanonical rows remain readable and can be explicitly repaired to TO DO.
// Terminal activities may only be reopened to TO DO (or repeat the same status).
export function canTransitionActivity(current: string, next: ActivityStatus): boolean {
  if (current === next) return true;
  if (!isActivityStatus(current) || isTerminalActivity(current)) return next === "TO DO";
  return true;
}
export async function cancelActiveActivityReminders(connection: PoolConnection, activityId: number): Promise<void> {
  await connection.execute(
    "UPDATE activity_reminders SET status = 'CANCELLED', revision = revision + 1, updatedAt = UTC_TIMESTAMP(6) WHERE idAktivitas = ? AND status IN ('PENDING','DUE')",
    [activityId],
  );
}
// Only use with a trusted SQL alias, never a request-derived identifier.
export const activeReminderColumn = "(a.status NOT IN ('DONE','CANCELLED') AND EXISTS (SELECT 1 FROM activity_reminders r WHERE r.idAktivitas = a.idAktivitas AND r.status IN ('PENDING','DUE') AND (r.expiresAt IS NULL OR r.expiresAt > UTC_TIMESTAMP(6)))) AS hasReminder";
export function activityReadModel<T extends {hasReminder?: unknown}>(row: T): Omit<T, "hasReminder"> & {hasReminder: boolean} {
  return { ...row, hasReminder: Boolean(row.hasReminder) };
}

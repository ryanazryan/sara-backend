import { DEFAULT_NOTIFICATION_PREFERENCES, mergePreferences, type NotificationPreferences } from "../validators/notification-preferences.validators.js";

export type PreferenceDecision = { action: "ALLOW" } | { action: "SKIP"; code: "PUSH_DISABLED" | "ACTIVITY_REMINDERS_DISABLED" | "PREFERENCES_INVALID" } | { action: "DEFER"; code: "QUIET_HOURS" };
const minutes = (s: string): number => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
export function localMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", numberingSystem: "latn" }).formatToParts(at);
  const hour = Number(parts.find(p => p.type === "hour")?.value);
  const minute = Number(parts.find(p => p.type === "minute")?.value);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) throw Error("Invalid local clock");
  return hour * 60 + minute;
}
/** Evaluate actual instants, not hypothetical local timestamps. DST gaps/folds need no conversion. */
export function evaluateNotificationPreferences(p: NotificationPreferences, at: Date): PreferenceDecision {
  const checked = mergePreferences({ ...DEFAULT_NOTIFICATION_PREFERENCES }, p);
  if (!checked.ok || !Number.isFinite(at.getTime())) return { action: "SKIP", code: "PREFERENCES_INVALID" };
  if (!p.pushEnabled) return { action: "SKIP", code: "PUSH_DISABLED" };
  if (!p.activityRemindersEnabled) return { action: "SKIP", code: "ACTIVITY_REMINDERS_DISABLED" };
  if (!p.quietHoursEnabled) return { action: "ALLOW" };
  try {
    const now = localMinutes(at, p.timeZone!);
    const start = minutes(p.quietHoursStart), end = minutes(p.quietHoursEnd);
    const inside = start < end ? now >= start && now < end : now >= start || now < end;
    return inside ? { action: "DEFER", code: "QUIET_HOURS" } : { action: "ALLOW" };
  } catch { return { action: "SKIP", code: "PREFERENCES_INVALID" }; }
}
// DB returns numeric tinyints; missing LEFT JOIN row is the backward-compatible default.
export type PreferenceColumns = { preferenceOwner: number | null; pushEnabled: number | null; activityRemindersEnabled: number | null; quietHoursEnabled: number | null; quietHoursStart: string | null; quietHoursEnd: string | null; timeZone: string | null };
export const preferenceColumns = `p.idPengguna AS preferenceOwner,p.pushEnabled,p.activityRemindersEnabled,p.quietHoursEnabled,TIME_FORMAT(p.quietHoursStart,'%H:%i') AS quietHoursStart,TIME_FORMAT(p.quietHoursEnd,'%H:%i') AS quietHoursEnd,p.timeZone`;
export function decodePreferences(row: PreferenceColumns): NotificationPreferences | null {
  if (row.preferenceOwner === null) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  if ([row.pushEnabled, row.activityRemindersEnabled, row.quietHoursEnabled].some(v => v !== 0 && v !== 1) || row.quietHoursStart === null || row.quietHoursEnd === null) return null;
  const p: NotificationPreferences = { pushEnabled: row.pushEnabled === 1, activityRemindersEnabled: row.activityRemindersEnabled === 1, quietHoursEnabled: row.quietHoursEnabled === 1, quietHoursStart: row.quietHoursStart, quietHoursEnd: row.quietHoursEnd, timeZone: row.timeZone };
  const checked = mergePreferences({ ...DEFAULT_NOTIFICATION_PREFERENCES }, p);
  return checked.ok ? checked.data : null;
}

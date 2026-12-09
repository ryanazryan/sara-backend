export type NotificationPreferences = {
  pushEnabled: boolean;
  activityRemindersEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  timeZone: string | null;
};
export type PreferencesPatch = Partial<NotificationPreferences>;
export type Validation<T> = { ok: true; data: T } | { ok: false; message: string };
export const DEFAULT_NOTIFICATION_PREFERENCES: Readonly<NotificationPreferences> = Object.freeze({
  pushEnabled: true, activityRemindersEnabled: true, quietHoursEnabled: false,
  quietHoursStart: "22:00", quietHoursEnd: "07:00", timeZone: null,
});
const boolKeys = ["pushEnabled", "activityRemindersEnabled", "quietHoursEnabled"] as const;
const timeKeys = ["quietHoursStart", "quietHoursEnd"] as const;
const keys = [...boolKeys, ...timeKeys, "timeZone"] as const;
const invalid = <T>(message: string): Validation<T> => ({ ok: false, message });
export function validQuietTime(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}
export function validPreferencesZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 3 || value.length > 80 || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; }
  catch { return false; }
}
export function parsePreferencesPatch(value: unknown): Validation<PreferencesPatch> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid("Invalid preferences body");
  const body = value as Record<string, unknown>;
  const supplied = Object.keys(body);
  if (!supplied.length || supplied.some(k => !keys.some(allowed => allowed === k))) return invalid("Provide only supported notification preferences");
  const data: PreferencesPatch = {};
  for (const k of boolKeys) if (Object.hasOwn(body, k)) {
    const v = body[k]; if (typeof v !== "boolean") return invalid(`${k} must be boolean`); data[k] = v;
  }
  for (const k of timeKeys) if (Object.hasOwn(body, k)) {
    const v = body[k]; if (!validQuietTime(v)) return invalid(`${k} must be HH:mm`); data[k] = v;
  }
  if (Object.hasOwn(body, "timeZone")) {
    const v = body.timeZone; if (v !== null && !validPreferencesZone(v)) return invalid("timeZone must be a valid IANA timezone or null"); data.timeZone = v;
  }
  return { ok: true, data };
}
export function mergePreferences(current: NotificationPreferences, patch: PreferencesPatch): Validation<NotificationPreferences> {
  const next = { ...current, ...patch };
  const validated = parsePreferencesPatch(next);
  if (!validated.ok) return validated;
  if (next.quietHoursStart === next.quietHoursEnd) return invalid("Quiet hours start and end must be different");
  if (next.quietHoursEnabled && next.timeZone === null) return invalid("timeZone is required when quiet hours are enabled");
  return { ok: true, data: next };
}

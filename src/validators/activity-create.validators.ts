import { isTerminalActivity } from "../services/activity-lifecycle.service.js";
import { parseAktivitas, type AktivitasFields, type Validation } from "./activity.validators.js";
import { isFutureReminder, parseReminder } from "./reminder.validators.js";

export type InlineReminder = { triggerAt: string; expiresAt: string | null };
export type ActivityCreateInput = { activity: AktivitasFields; reminder?: InlineReminder | null };
const invalid = (message: string): Validation<ActivityCreateInput> => ({ ok: false, message });

export function parseActivityCreate(input: unknown): Validation<ActivityCreateInput> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid("Invalid activity body");
  const { reminder, ...activityBody } = input as Record<string, unknown>;
  const parsed = parseAktivitas(activityBody);
  if (!parsed.ok) return parsed;
  const activity = parsed.data;
  if (reminder === undefined) return { ok: true, data: { activity } };
  if (reminder === null) return { ok: true, data: { activity, reminder: null } };
  if (isTerminalActivity(activity.status ?? "TO DO")) return invalid("Terminal activities cannot have active reminders");
  const checked = parseReminder(reminder);
  if (!checked.ok) return invalid(checked.message);
  const triggerAt = checked.data.triggerAt;
  const expiresAt = checked.data.expiresAt ?? null;
  if (!triggerAt || !isFutureReminder(triggerAt, expiresAt)) return invalid("Reminder trigger must be in future and expiry must be later");
  if (!activity.waktuMulai || triggerAt > activity.waktuMulai) return invalid("Inline reminder requires scheduled activity and triggerAt no later than waktuMulai");
  return { ok: true, data: { activity, reminder: { triggerAt, expiresAt } } };
}

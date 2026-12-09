import type { Request, Response } from "express";
import { parsePreferencesPatch } from "../validators/notification-preferences.validators.js";
import { PreferencesError, readPreferences, updatePreferences } from "../services/notification-preferences.service.js";
const owner = (res: Response): number => res.locals.authUserId as number;
async function respond(res: Response, work: () => Promise<unknown>): Promise<void> {
  try { res.json({ success: true, data: await work() }); }
  catch (error) {
    if (error instanceof PreferencesError) { res.status(error.status).json({ success: false, message: error.message }); return; }
    throw error;
  }
}
export async function getNotificationPreferences(_req: Request, res: Response): Promise<void> {
  await respond(res, () => readPreferences(owner(res)));
}
export async function patchNotificationPreferences(req: Request, res: Response): Promise<void> {
  const parsed = parsePreferencesPatch(req.body);
  if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
  await respond(res, () => updatePreferences(owner(res), parsed.data));
}

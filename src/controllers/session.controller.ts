import type { Request, Response } from "express";
import { listSessions, revokeAllSessions, revokeSession, rotateRefreshToken, type SessionClaims } from "../services/session.service.js";
import { parseRefreshRequest, validSessionId } from "../validators/session.validators.js";
import { writeLog } from "../utils/structured-logger.js";
const claims = (res: Response): SessionClaims => ({ userId: res.locals.authUserId as number, authVersion: res.locals.authVersion as number, sessionId: (res.locals.authSessionId ?? null) as string | null });
const invalid = { success: false, code: "SESSION_REVOKED", message: "Missing or invalid access token" };
export async function refreshSession(req: Request, res: Response): Promise<void> {
  const parsed = parseRefreshRequest(req.body);
  if (!parsed.ok) { res.status(422).json({ success: false, message: parsed.message }); return; }
  const result = await rotateRefreshToken(parsed.data.refreshToken);
  if (result.kind !== "ok") {
    if (result.kind === "reused") writeLog("warn", "auth.refresh_reuse", { requestId: res.locals.requestId });
    res.status(401).json({ success: false, code: result.kind === "reused" ? "REFRESH_TOKEN_REUSED" : "INVALID_REFRESH_TOKEN", message: "Session unavailable; please log in again" });
    return;
  }
  res.json({ success: true, data: result.data });
}
export async function readSessions(_req: Request, res: Response): Promise<void> {
  res.json({ success: true, data: await listSessions(claims(res)) });
}
export async function logout(req: Request, res: Response): Promise<void> {
  const actor = claims(res);
  if (!actor.sessionId) { res.status(409).json({ success: false, code: "SESSION_UPGRADE_REQUIRED", message: "Legacy token has no individual session; use logout-all or log in again" }); return; }
  const result = await revokeSession(actor, actor.sessionId);
  if (result !== "ok") { res.status(401).json(invalid); return; }
  res.status(204).end();
}
export async function logoutAll(_req: Request, res: Response): Promise<void> {
  if (!(await revokeAllSessions(claims(res)))) { res.status(401).json(invalid); return; }
  res.status(204).end();
}
export async function deleteSession(req: Request, res: Response): Promise<void> {
  if (!validSessionId(req.params.id)) { res.status(422).json({ success: false, message: "Invalid session ID" }); return; }
  const result = await revokeSession(claims(res), req.params.id);
  if (result === "invalid") { res.status(401).json(invalid); return; }
  if (result === "missing") { res.status(404).json({ success: false, message: "Session not found" }); return; }
  res.status(204).end();
}

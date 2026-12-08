import { createHash } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { parseEmailOnly } from "../validators/auth.validators.js";
export function authEmailKey(body: unknown): string | null {
  const parsed = parseEmailOnly(body);
  return parsed.ok ? "email:" + createHash("sha256").update(parsed.data.email).digest("hex") : null;
}
// Separate per-operation budgets, independent of account existence and IP.
// Memory store is single-instance and resets on process restart.
export function accountAuthLimiter(limit: number) {
  return rateLimit({windowMs:15*60*1000,limit,standardHeaders:true,legacyHeaders:false,
    skip:req=>authEmailKey(req.body)===null,
    keyGenerator:req=>authEmailKey(req.body) ?? "invalid",
    message:{success:false,code:"AUTH_RATE_LIMITED",message:"Too many requests. Try again later."}});
}

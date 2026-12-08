import { validLegalVersion, type LegalConfig } from "../config/legal-consent.js";
export type ConsentInput = { acceptedTerms: true; termsVersion: string; acceptedPrivacy: true; privacyVersion: string };
export const consentFields = ["acceptedTerms", "termsVersion", "acceptedPrivacy", "privacyVersion"] as const;
type Invalid = { ok: false; status: 409 | 422; code: string; message: string };
type Result = { ok: true; data: ConsentInput | null } | Invalid;
const error = (status: 409 | 422, code: string, message: string): Invalid => ({ ok: false, status, code, message });
export function parseConsent(value: unknown, config: LegalConfig, registration = false): Result {
  if (!value || typeof value !== "object" || Array.isArray(value)) return error(422,"INVALID_CONSENT","Invalid request body");
  const body = value as Record<string, unknown>;
  if (!registration && Object.keys(body).some(k => !consentFields.some(f => f === k)))
    return error(422,"INVALID_CONSENT","Unexpected consent field");
  const supplied = consentFields.some(k => Object.hasOwn(body,k));
  if (!supplied && registration && config.mode !== "required") return { ok:true,data:null };
  if (config.mode === "disabled") return error(409,"LEGAL_NOT_PUBLISHED","Legal documents are not enabled");
  if (body.acceptedTerms !== true || body.acceptedPrivacy !== true || !validLegalVersion(body.termsVersion) || !validLegalVersion(body.privacyVersion))
    return error(422,"CONSENT_REQUIRED","Explicit acknowledgement of both current legal documents is required");
  if (body.termsVersion !== config.terms.version || body.privacyVersion !== config.privacy.version)
    return error(409,"LEGAL_VERSION_MISMATCH","Reload current legal documents before accepting");
  return {ok:true,data:{acceptedTerms:true,termsVersion:body.termsVersion,acceptedPrivacy:true,privacyVersion:body.privacyVersion}};
}

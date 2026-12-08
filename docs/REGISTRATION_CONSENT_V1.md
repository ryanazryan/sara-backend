# BE-WC-49 — Registration consent and legal metadata

This feature records explicit Terms acceptance and Privacy Policy acknowledgement. It is not blanket consent for all data processing or proof of legal compliance. The team must publish reviewed documents, determine applicable processing bases/retention, and maintain immutable versioned copies. No real legal document or URL is supplied by this patch.

## Configuration

`LEGAL_CONSENT_MODE=disabled` (default): public metadata has null documents, legacy registration works, acceptance requests fail 409. No history is backfilled.

`optional`: set `LEGAL_TERMS_VERSION`, `LEGAL_TERMS_URL`, `LEGAL_PRIVACY_VERSION`, `LEGAL_PRIVACY_URL` to published, versioned HTTPS documents. A registration with no acknowledgement is allowed; if supplied, both explicit true flags and matching current versions are mandatory. Existing users may acknowledge after login.

`required`: same metadata, but registration requires both acknowledgements. This mode does NOT block login/refresh or existing accounts from other APIs. Client rollout and legal review are prerequisites. Never reuse a version for revised content or URL. The API does not download/verify URL contents; operator publication is required. Apply environment changes by recreating API. Do not use example.test on VPS.

## Contract

- `GET /api/legal` (public): `{success:true,data:{mode,terms:{version,url}|null,privacy:{version,url}|null}}`.
- `GET /api/auth/consents` (Bearer): same metadata, enabled documents additionally include `acceptedAt` (UTC ISO string or null), plus `currentAccepted` boolean. Disabled mode returns null documents and false. No arbitrary user identifier accepted or needed.
- `POST /api/auth/consents` (Bearer session JWT): body exactly `{acceptedTerms:true,termsVersion:"...",acceptedPrivacy:true,privacyVersion:"..."}`. Returns current status with HTTP 200. Replays preserve original timestamps. A new document version creates a new row; old records are retained. Rejects malformed/partial consent (422), stale version or disabled feature (409), legacy session (409), revoked session (401). A reused version with changed URL for a previously recorded acknowledgement produces 409; operator must publish a new version.
- `POST /api/auth/register`: accepts the same four fields alongside existing register fields. The account and both legal records are committed atomically before OTP delivery. Existing 503 behavior on email failure is preserved (account exists, resend OTP later). No token after email verification. No change to existing profile response.

No timestamp or URL supplied by clients is used as acceptance evidence. Only authenticated ownership and server-generated UTC timestamps are stored. Acknowledgements are deleted with account deletion via FK; account deletion/retention policy is separate. No IP/device fingerprint collected.

## Rollout

Apply migration 0040 after verified backup, with API/worker stopped. Check migration status is 40 files, pending 0 before recreating services. Leave mode disabled until published documents exist. For local integration tests use the guarded `sara_migration_test` DB only; tests use synthetic `.test` URLs and explicitly disable Resend.

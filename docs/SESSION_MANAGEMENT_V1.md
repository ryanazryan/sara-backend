# BE-WC-26 — Session Management & Refresh Token Security

## Contract
All login requests continue to accept `email`, `password`. Optional `deviceName` (1–100 printable characters) and `platform` (`android`, `ios`, `web`, `other`) are labels, not trusted device identity. `data.token` and `data.user` are unchanged in shape; `refreshToken`, `expiresIn` (900 seconds), `refreshExpiresAt` (UTC) and `sessionId` are new. All new logins use 15-minute access tokens and 30-day absolute sessions. A maximum of 20 active sessions/account is enforced; login returns 409 SESSION_LIMIT when reached.

| Method | Path | Auth | Success |
|---|---|---|---|
| POST | /api/auth/refresh | refresh token in JSON body | 200 token bundle |
| POST | /api/auth/logout | Bearer access token | 204 |
| POST | /api/auth/logout-all | Bearer access token | 204 |
| GET | /api/auth/sessions | Bearer access token | 200 active sessions |
| DELETE | /api/auth/sessions/{id} | Bearer access token | 204 |

Refresh body: `{ "refreshToken": "<64 lowercase hex characters>" }`. Returns `{success:true,data:{token,refreshToken,expiresIn,refreshExpiresAt,sessionId}}`. No access token required. Refresh does not extend the absolute expiry. Invalid/expired/revoked token gives 401 INVALID_REFRESH_TOKEN. Reuse of any consumed token from an active session gives 401 REFRESH_TOKEN_REUSED and revokes the entire session family. A duplicate request can revoke the newly issued credentials, by design. Invalid format 422; IP throttle 429. The session list excludes expired or revoked sessions, and exposes only device labels and timestamps. DELETE of another user's or absent session returns 404. Repeating logout with a revoked bearer returns 401. Logout-all increments authVersion and revokes every session, including legacy JWTs. Password change/reset also revoke every session. In-flight operations authorized before revocation may still finish.

## Mobile integration (coordinate before staging release)
- Persist the access and refresh pair in platform secure storage (e.g. Keychain/Keystore), not logs or plain AsyncStorage. Store the new pair together after every refresh. Do not put refresh tokens in URLs or authorization headers.
- Use a single shared refresh promise/mutex per session. When a request encounters 401, first check whether a newer token already exists; refresh only once. Retry an original request at most once after successful refresh, and avoid blindly repeating non-idempotent mutations if outcome is unknown.
- A refresh request with unknown network outcome is not safe to retry with the same token; require login again rather than risk replay. A 401 from refresh requires clearing credentials and login. Do not recursively refresh login/refresh requests. A 429 should not trigger a retry storm.
- Logout while access token is valid. If expired, refresh once before logout. Clear local credentials on logout; if offline, local clearing is not proof of server revocation.
- Legacy JWTs without `sid` remain accepted for their existing lifetime and authVersion. They have no session row; logout returns 409 SESSION_UPGRADE_REQUIRED, logout-all works, session listing has no `current` row. Existing users should log in again to upgrade. New login response needs client refresh support before rollout; do not deploy until frontend is coordinated.
- FCM installation registrations are independent of sessions. Logout does not automatically disable FCM registration; frontend must deregister/disable the device via existing device endpoint before logout when applicable. This is not yet an atomic integration.

## Security & operations
Two additive migrations: 0026_auth_sessions, 0027_auth_refresh_tokens. Refresh tokens are cryptographically random 256-bit values. Only domain-separated SHA-256 digests are persisted; spent token hashes are retained for the session lifetime for reuse detection. No token contents in logs. User-row-first transactions serialize login, refresh, revocation, password mutations. Each authenticated request validates authVersion and active session (for sid JWTs). IP limits are process-local, not distributed. Expired sessions are cleaned for that user on login; no global scheduled purge yet. Add an indexed batched cleanup job for inactive accounts before large-scale production use. Do not purge consumed token rows of an active session. No new dependencies. Existing test helper can issue legacy JWTs for fixtures.

## Deployment
Run isolated migrations and regression first. Coordinate mobile refresh flow. Apply additive migrations before starting the new backend; use maintenance procedure for any older pending activity-history trigger migrations. Do not roll back to an old API while accepting newly issued tokens: old middleware does not enforce sid revocation. If emergency rollback is required, invalidate tokens (rotate JWT_SECRET across instances and revoke session rows), coordinate re-login, and restore a known compatible application version. Keep database backups; do not delete applied migrations. Real device acceptance and actual FCM logout behavior are pending.

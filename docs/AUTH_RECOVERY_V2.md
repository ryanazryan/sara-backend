# Authentication V2 — Account recovery

Base URL `/api`. Existing registration, email verification, resend and login request/response formats remain unchanged. Registration OTP still uses `email_verification_codes`; password recovery has a separate table and purpose-separated HMACs. No deep links or new dependencies.

## Frontend contract

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| POST | `/auth/forgot-password` | `{email}` | 200 generic response, including unknown/unverified accounts, cooldown or delivery failure |
| POST | `/auth/verify-reset-otp` | `{email,code}` | 200 `{success:true,data:{resetToken,expiresIn:600}}` |
| POST | `/auth/reset-password` | `{email,resetToken,newPassword,confirmPassword}` | 200 `{success:true,message}` |
| POST | `/auth/change-password` | `{currentPassword,newPassword,confirmPassword}` + Bearer JWT | 200 `{success:true,message}` |

Resend recovery OTP uses forgot-password again, not resend-otp. Never show the generic success message as proof of actual delivery. OTP is a six-digit string including leading zeros, five minutes, 60-second resend cooldown, five failed attempts per code. The next request after five incorrect attempts returns 429. OTP verification consumes the code, returns a 64-character lowercase hex token (32 random bytes), valid ten minutes, bound to the account and stored as a purpose-specific HMAC. No JWT is issued by recovery. An active verified reset token is not invalidated by anonymous resend; if lost, wait until it expires. Reset requires verified email; unverified users use existing registration resend/verify. Invalid/expired OTP or token: 400 `INVALID_RESET_OTP` or `INVALID_RESET_TOKEN`. Invalid fields: 422. Wrong current password/invalid JWT: 401. Shared IP auth limiter: 20 requests/15 minutes, in-process. Passwords must be 8–72 characters, letters and digits, no whitespace, confirmation matches. Password change/reset rejects reusing current password.

Reset/change password transaction increments `authVersion`, records `passwordChangedAt` in UTC and removes recovery challenge. Existing JWTs without version claim are treated as version 0; login issues a versioned token. Protected routes check current account version in DB. After password changes, all previously issued JWTs fail with 401 on subsequent authorization checks (already authorized in-flight requests are not cancelled). UI clears local JWT and returns to Login. No individual-device session management, refresh token, remote logout, login 2FA, or email change in this release. `passwordChangedAt` is recorded but not yet exposed in profile response. No static OTP bypass for password recovery. Test uses injected email sender, not a public testing endpoint.

## Deployment

Apply migrations 0015 and 0016 before starting new API. Back up DB first. Never run integration tests against production. Rolling back to the old API after a password change would disable version checks and could accept unexpired pre-change tokens; if emergency rollback is necessary rotate JWT_SECRET across services before exposing old API (all users will re-login). Do not drop the new tables/columns or edit applied migration checksums. Version-check DB reads add one lookup per authenticated request; monitor latency.

## Known limits

Generic response hides account existence in the HTTP body/status, but synchronous Resend delivery may create observable timing differences; queue-based uniform delivery and distributed rate limiting are further hardening work. Delivery failures are intentionally not exposed to callers, but logged without recipient or OTP. Actual Resend sender must be verified for delivery to arbitrary recipients; the test sender is restricted. Real delivery acceptance, MySQL migrations and full regression remain required. HTML brand templates are separate from recovery logic. No live secrets in code or Postman exports. Clear reset token from mobile memory/environment after successful use or expiry.

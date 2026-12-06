# BE-WC-25 — User Profile Management

## API

All routes require Bearer JWT. Existing login and registration payloads are unchanged.

- GET /api/auth/me: existing id, name, email, emailVerified; adds nullable phoneNumber, photoPath, photoUpdatedAt.
- PATCH /api/auth/me: accepts only name (2–100 characters, trimmed, at least one letter) and phoneNumber (international + followed by 7–15 digits, or null to clear). At least one field is required. Omitted fields are unchanged. Phone is unverified contact information, not unique and not used for authentication. Email, password, user IDs and verification flags are rejected.
- PUT /api/auth/me/photo: raw bytes (not multipart, JSON, or base64), Content-Type image/png or image/jpeg; returns updated profile, 200. Limit 2097152 bytes and 4096 pixels per dimension. Unsupported media/encoding 415; oversized 413; invalid structure 422.
- GET /api/auth/me/photo: returns private photo bytes with Content-Type and no-store, or 404. No public image URL and no user ID in the path.
- DELETE /api/auth/me/photo: idempotent 204; profile fields become null.

## Frontend

Use GET /auth/me after login. The photoPath is relative to the server origin and already contains /api; do not append it to a base URL ending in /api. Fetch it with the Bearer JWT. Clear local photo data on logout/account switch. Do not place JWTs in URLs. After upload refresh profile and image, using photoUpdatedAt as a UI refresh key. Convert HEIC/WebP or other formats to JPEG/PNG and resize/compress on device before upload. Keep the login response unchanged. Profile mutations share a per-process IP write limiter of 30 requests per 15 minutes, checked after JWT auth.

## Storage and constraints

Migration 0024 adds optional phoneNumber to Pengguna. Migration 0025 creates a separate per-user photo table (one row per account, MEDIUMBLOB, foreign key cascading on user deletion). This avoids including photo bytes in login or profile JSON. Replacements are a single upsert. No new npm dependency, bucket, public static directory or external image provider. A 2 MiB cap limits each image, but database/backups will grow with user count; monitor capacity and max_allowed_packet, and consider object storage if usage grows. JPEG/PNG structural checks are not full decoding, malware scanning, EXIF stripping, or re-encoding. Images may retain private metadata. The app should strip metadata before upload when possible. Only the owning authenticated account can retrieve the stored bytes. No claim of verified phone or identity.

## Rollout

Apply migrations to sara_migration_test and run the full regression first. For deployment, backup MySQL and verify packet limit is sufficient for a 2 MiB upload; deploy schema before code. BE-WC-24 history-trigger maintenance requirements still apply if its migrations have not been deployed. Do not run integration tests on production data. Real-device photo rendering/upload acceptance is separate from automated tests.

# BE-WC-34 — Notification Preferences V1

## Scope

Authenticated account-level preferences for existing activity-reminder push deliveries only. No new notification producer, daily/weekly summaries, email channel, or device settings are introduced. Device permission, active session, token eligibility, reminder state, revision, terminal activity status, explicit expiry, and the existing 24-hour delivery cutoff remain required. Settings never delete or cancel reminders and never suppress the database inbox event produced when a reminder becomes DUE.

## HTTP contract

- `GET /api/notifications/preferences`: HTTP 200, reads preferences or virtual defaults without inserting a row.
- `PATCH /api/notifications/preferences`: HTTP 200, applies a non-empty partial JSON object. Unknown fields (including owner IDs), wrong types, null booleans, invalid times/zones, equal start/end, and quiet hours without timezone are rejected (422). All omitted fields are retained. Validation occurs again on the merged state under an account row lock. User identity is obtained only from authentication. HTTP 401 for missing/invalid authentication; unexpected database/server failures use the existing error handling.

Both return `{ "success": true, "data": { "pushEnabled": true, "activityRemindersEnabled": true, "quietHoursEnabled": false, "quietHoursStart": "22:00", "quietHoursEnd": "07:00", "timeZone": null } }` for the default state. Times are local 24-hour `HH:mm`, timezone is a runtime-supported named IANA timezone (or `null` when quiet hours are off). No profile timezone currently exists; frontend must send the desired timezone explicitly. The same account preference applies to all eligible devices. Settings do not override OS permission or revive revoked sessions.

## Persistence

Migration `0043_create_user_notification_preferences.sql` creates one optional row per user, with cascade on account deletion and database checks. GET does not write. PATCH uses existing user-row locking and an atomic upsert; concurrent disjoint partial updates do not overwrite omitted fields. UTC timestamps are server-generated. No migration backfill, new dependency, or change to existing delivery/reminder/inbox schemas.

## Delivery policy

- No stored row: existing push behavior remains allowed.
- Master or activity-reminder push disabled: eligible outbox rows become terminal `SKIPPED`, with `PUSH_DISABLED` or `ACTIVITY_REMINDERS_DISABLED`. Re-enabling does not resurrect these rows. A device newly eligible later can still receive a newly queued delivery under the existing 24-hour window; this is a per-delivery policy, not a historical account-wide suppression ledger.
- Quiet hours enabled: evaluate actual UTC instants with Node Intl timezone rules. Same-day and cross-midnight windows use `[start,end)`. During spring-forward gaps or repeated fall-back hours, each actual instant is evaluated by its local clock. Invalid stored policy fails closed. Defer in existing `QUEUED`/`RETRY` status, set `lastErrorCode=QUIET_HOURS`, release lease and restore the claim's attempt count; `nextAttemptAt` is now plus 60 seconds. A deferred delivery can become eligible within roughly 60 seconds plus poll interval and processing/queue delay after preferences change or quiet hours end. Do not promise exact wake-up times. Expiry and 24-hour cutoff still take priority; normal retries and five-attempt limit are retained. `deferred` is an additional dispatch report count, not a new delivery state.
- Reclaim/skip evaluates disabled toggles for all queued/retry rows even when next attempt is in the future. Immediately before sender invocation, read fresh preferences together with the current reminder/device/session/lease checks. No database transaction spans a network request. An already in-flight send may still be accepted after a preference change; it cannot be recalled. Delivery remains at-least-once on crashes or lease expiry; exactly-once external delivery is not claimed.
- Claim one row at a time so waiting work does not age in a claimed batch. Conditional final writes match the claim's lease timestamp and attempt count; an outdated worker cannot settle a newer claim. A crash before deferral is persisted may consume an attempt, as with existing lease recovery. Preserve unique outbox key, 90-second lease, FCM invalid-token handling and retry delays. No change to the generic FCM message body.

## Deployment and verification

Apply migration 0043 before starting the new API/worker, including during consolidated VPS rollout. Users with no preferences retain legacy behavior. No real FCM credentials or device tokens are needed for tests. Run unit and integration tests with `NODE_ENV=test DB_NAME=sara_migration_test NOTIFICATION_PROVIDER=mock`; stop other workers using that test database because dispatcher scans all eligible jobs. Integration tests use synthetic users, real MySQL and injected mock senders; they clean fixtures (activities before users). Tests deliberately simulate worker retries and move fixture `nextAttemptAt` to avoid real waits. Test actual mobile/FCM delivery separately once integrated. Monitor queue backlog and deferral counts before scaling; re-evaluation costs increase with pending work. Product acceptance of V1 policy and notification UI remains a team decision.

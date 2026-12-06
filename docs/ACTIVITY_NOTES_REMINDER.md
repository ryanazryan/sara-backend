# BE-WC-24 — Activity notes and atomic creation

Base: PR #22. Existing routes are unchanged (45 HTTP methods).

- catatan: optional nullable text, trim, maximum 5000 JS UTF-16 code units; blank clears; omitted on PATCH preserves. Read/list/calendar/conflicts include it. Treat as plain text; never render as HTML.
- POST /api/aktivitas accepts optional reminder: null or { triggerAt, expiresAt? }. Explicit timezone, future trigger no later than scheduled activity start; expiry must be later. One transaction creates activity, history and reminder. Response keeps data as the activity and includes top-level reminder (or null) only if supplied. Existing POST calls need no changes. No exactly-once guarantee for repeated POST; prevent double submit client-side. Existing reminder CRUD and schedule shift rules remain unchanged; PATCH /aktivitas does not accept a nested reminder.
- NLP /parse accepts optional explicit catatan, preserved in draft; /confirm accepts optional overrides.catatan. No model inference of notes. Existing confirmation replay hashes are unchanged when catatan is omitted. Historical already-confirmed snapshots are unchanged.
- History insert/update/delete triggers include catatan in before/after snapshots. Older entries are unchanged. Note text remains in historical snapshots by design; account deletion/retention policy is separate.

Example POST /api/aktivitas (replace times with future dates):

    {"namaAktivitas":"Review tugas SARA","catatan":"Siapkan slide demo","waktuMulai":"2027-01-10T10:00:00+07:00","reminder":{"triggerAt":"2027-01-10T09:45:00+07:00","expiresAt":null}}

## Deployment warning

Migrations 0017-0023 add a nullable column then replace three MySQL history triggers in separate one-statement migrations. MySQL DDL is not transactional. Take verified DB backup, stop API/worker and all other DB writers before applying migrations; do not restart until all migrations applied and triggers checked. Do not modify old migration files or manually mark failed migrations applied. If interrupted, inspect migration ledger and trigger state before recovery. No backfill required. Keep notes out of logs. This is additive for application rollback after successful migrations, but dropping the column/trigger rollback is not automated.

## Tests

Use sara_migration_test exclusively. Migration count 23; test files expected 34; route inventory 45. Real reminder delivery and mobile acceptance still required.

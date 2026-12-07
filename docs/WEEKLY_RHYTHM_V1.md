# BE-WC-48 — Weekly Rhythm Dashboard

`GET /api/dashboard/overview?timeZone=Asia/Makassar` now includes `data.weeklyRhythm`.
No endpoint, request parameter, migration or dependency was added.

- `weekStart` and `weekEnd`: inclusive Monday/Sunday calendar labels in the requested timezone.
- `days`: exactly seven ascending date labels, with zero counts on empty days.
- Count only scheduled activities whose local start date belongs to that week. Cross-midnight activities count once, on their start date. Unscheduled activities are omitted.
- `completed`: current DONE status; `cancelled`: current CANCELLED; `pending`: all other statuses (including historical noncanonical statuses, consistent with dashboard).
- `overdue`: pending and COALESCE(waktuSelesai,waktuMulai) strictly earlier than the request's generatedAt at database second precision.
- Totals include cancelled; total = completed + pending + cancelled; overdue is a subset of pending.
- Weekly totals cover all matching activities independently of todayLimit/upcomingLimit. Today summary retains its original overlap semantics and can differ from the weekly day's counts.
- The week is derived from a single request timestamp; reads share the existing REPEATABLE READ read-only transaction. Seven bounded UTC ranges use the owner/start index without MySQL timezone tables.
- The frontend computes progress (completed/total, 0 if total=0), activity dots (total>0), and regular days (completed>0).

The example in the frontend request listed total 14 with 8 completed, 6 pending and 1 cancelled; those add to 15. This contract enforces consistent totals rather than copying that example.

Validation: run `yarn tsx --test tests/weekly-rhythm.unit.test.ts`, `DB_NAME=sara_migration_test yarn tsx --test tests/weekly-rhythm.api.integration.test.ts`, `DB_NAME=sara_migration_test yarn test:all`, `yarn typecheck`, `yarn build`, and `yarn qa:contract`. Expected inventory remains 67 methods and 39 migrations.

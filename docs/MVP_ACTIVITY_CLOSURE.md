# MVP activity closure (BE-WC-41–43)

Proposed lifecycle for team acceptance: TO DO, IN PROGRESS, DONE, CANCELLED. Nonterminal states may move to any canonical state. DONE/CANCELLED can only repeat or reopen to TO DO. Unknown historical status remains readable and can be repaired to TO DO. New status writes use the canonical vocabulary. No automatic status rewrite of legacy data. An explicit reopen does not resurrect old reminders.

Completing/cancelling an activity cancels PENDING/DUE reminders in the same transaction under the owner lock. Inline creation of a terminal activity with reminder is rejected; standalone reminder creation/update on terminal activities returns 409 ACTIVITY_TERMINAL. Smart Assistance rejects scheduling suggestions for terminal activities. Previously delivered notifications cannot be recalled; provider requests already in flight may still complete. Migration 0036 cancels pre-existing active reminders linked to terminal activities; review staging data and backup before migration.

Activity CRUD read responses, schedule and schedule-conflict activity rows include boolean hasReminder (unexpired PENDING/DUE and nonterminal), consistent with Dashboard. Existing endpoint count remains 65. No new endpoint. API statuses: 422 noncanonical status, 409 invalid transition or terminal reminder mutation. Frontend must render legacy unknown values safely and map checkbox reopen to TO DO.

This batch does not implement unified timeline, session/device binding, consistent conflict semantics, suggestion dismissal, Resend domain, or end-to-end acceptance. Manual creation allows canonical terminal statuses only without a reminder. No production deployment before CI and integration review.

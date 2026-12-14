# AI Conversation V2 — implementation candidate

Baseline: `36e465c` (Angga's two commits). V1 remains on `/api/ai` and V2 uses `/api/v2/ai`. The experimental, unmerged singular `/api/ai/conversation` is replaced, not an alias. Existing plural V1 routes retain their original contracts and are isolated from V2 thread IDs. V2 shares the account's conversation quota and reuses the existing authentication, scheduling lock, conflict rules, validators, history attribution, and extraction services.

## Enable and call

Set `CONVERSATION_V2_ENABLED=true` explicitly in the API process. Keep the production flag off until QA passes. Configure the existing Gemini key/model; `VOICE_ENABLED=true` and `GROQ_API_KEY` are needed for WAV, and `MULTIMODAL_ENABLED=true` plus the Gemini key for image/PDF. No new dependency.

`POST /api/v2/ai/conversation` accepts JSON and Bearer JWT. Every logical turn has a new UUID `clientTurnId`; retry the exact request with the SAME UUID when a response is lost. Send `conversationId:null` only for the first turn. Example:

```json
{"conversationId":null,"clientTurnId":"11111111-1111-4111-8111-111111111111","action":"message","text":"Besok belajar algoritma","timeZone":"Asia/Makassar","locale":"id-ID"}
```

Then send `Jam 10.00`, `Ubah jam 19.00 dan ingatkan 30 menit sebelumnya`, `Oke` with the returned `conversationId` and new UUIDs. `Oke` and other short acknowledgements are the explicit exception to the 4–500 character rule. It never writes; the client displays a review card and sends `action:confirm` only after a user action.

```json
{"conversationId":"<returned UUID>","clientTurnId":"<new UUID>","action":"confirm","confirmation":{"draftVersion":3}}
```

Batch confirmation requires `itemIds` (1–10 distinct UUIDs from the returned `items`). `overrides` is accepted for one selected item; revise individual items via messages before confirming a multi-selection. `allowOverlap:true` is rejected until product approval. `draft.version` must match the current immutable version. Every successful turn returns HTTP 200 with `{success:true,data:{conversationId,turnId,reply,status,draft,items,saved,replayed,serverTime}}`. Single draft has `structuredDraft`; batch has common metadata in `draft` and individual records in `items`. `saved` contains real `itemId`, `activity`, `reminder`. Treat `saved` as authoritative after confirm, not the original draft preview. Conflict options are advisory; final confirmation rechecks current schedule. `status` values: `draft_ready`, `needs_clarification`, `awaiting_confirmation`, `saved`, `informational`, `unsupported`. A message can return the existing active draft even when the turn has no new draft. All activities require a name and future scheduled time. Only Indonesian (`id-ID`) is supported. Timezone is fixed for a thread; default `Asia/Jakarta` if omitted on creation. Send the actual user's timezone at creation.

## Attachments and history

`POST /api/v2/ai/attachments` takes raw binary with exact `Content-Type`: `image/jpeg`, `image/png`, `image/webp`, `application/pdf` (5 MiB), or `audio/wav` (2 MiB, existing WAV restrictions). Returns `attachmentId`, `extractedText`, `requiresReview`, `sourceType`, `expiresAt`. Review extracted text before use; send attachment IDs on a message; maximum 10 IDs, combined extracted text at most 4096 characters. Raw files are not persisted. Attachment IDs expire after one hour; expired rows are cleaned on the owner's next upload and cascade on account deletion. This is a provisional retention policy, not guaranteed physical deletion exactly at expiry. A scheduled cleanup and finalized privacy policy are release follow-ups. Existing extraction endpoints are unchanged.

`GET /api/v2/ai/conversations?limit=20&offset=0`, `GET /api/v2/ai/conversations/{id}`, `DELETE /api/v2/ai/conversations/{id}` provide history/recovery. Delete cascades conversation, versions and turn replay records; it does not delete already saved activities. A previously used turn ID may be reusable after deletion; clients must not retry deleted conversations. V1 threads and V2 threads are not interchangeable. New V2 threads use separate state so V1's replay/draft semantics remain intact. A client switching versions starts a new conversation; no in-place conversion is included.

## Security and verification

Provider call is outside database transaction; snapshot is rechecked under owner lock before persisting. Same turn with different nested payload is rejected. Confirmation skips provider, validates version, ownership, expiry, selection, time/reminder, and conflict, and writes Activity + Reminder + attributed History atomically. Model output is a bounded typed proposal, never an authorization or database command. This does not prove the model always interprets natural-language facts correctly; real provider acceptance tests and user review are mandatory. V2 uses a separately bounded Gemini call and retains six recent messages. It cannot control arbitrary APIs, edit previously saved activities, or autonomously schedule. Overlap override, broader language support and retention policy remain open decisions.

New migrations 0046–0048 are additive; 0044/0045 remain unchanged. Run migrations on `sara_migration_test` only first. Tests include pure validation and an HTTP integration with a mocked provider; no actual Gemini/Groq usage in automated tests. Real provider live check, failure/concurrency stress, full regression, CI and staging deployment must pass before production. Existing V1 test count baseline: 65; expected with new files: 67. Expected API inventory: 89 (replace one experimental singular endpoint with five V2 methods). API index and Postman stay in existing files.

## Conversation list summary and search

`GET /api/v2/ai/conversations?limit=20&offset=0&q=algoritma` is an additive extension of the V2 list contract. `q` is optional (maximum 100 characters before trimming). Search is a literal, Unicode NFKC-normalized, case-insensitive substring of the title or the displayable **latest** preview, over all owned V2 conversations before pagination; it does not search full history, original extraction text, or other accounts. `%` and `_` are literal characters. Results are ordered by `updatedAt DESC, idConversation ASC`. The existing `limit` (1–100) and `offset` (0–1000000) remain supported. Pagination returns `limit`, `offset`, `count`, `total`, `hasMore`, `nextOffset` (null if no more). Offset pages are not a frozen snapshot across requests: refresh from offset 0 after a new turn or deletion and deduplicate by `idConversation`.

Each entry retains `idConversation`, `title`, `timeZone`, `turnRevision`, `createdAt`, and `updatedAt`, and adds:

- `lastMessage`: null for no messages, otherwise `{role: "USER" | "ASSISTANT", text, createdAt}` from the largest message ID (including successful confirmation messages). Collapse whitespace and trim; at most 160 Unicode code points including ellipsis. Attachment-bearing user messages use `[Lampiran]`; assistant replies and ordinary user text are displayable. No extracted-text column, raw binary, saved object or attachment ID is emitted in the preview. Replies, titles and user-typed text can still contain personal information; the authenticated client should not expose them outside the account.
- `messageCount`: actual count of USER + ASSISTANT rows, including confirmation messages; replay adds no message.
- `draftCount`: number of items in the latest active, unconfirmed draft (0 for no draft, expired or confirmed). A selected batch confirmation closes the version, including unselected items, as in the existing confirmation contract.
- `status`: `saved` (latest draft confirmed), `expired` (latest unconfirmed draft TTL elapsed), `conflict` (active draft has live external or internal overlap), `needs_clarification` (active incomplete draft or clarification without a draft), `awaiting_confirmation` (active ready draft and last reply awaits confirmation), `draft_ready` (other active ready draft), `unsupported` or `informational` (no draft). Precedence follows that order; `hasConflicts` is computed for active drafts on every read using current schedule and the shared half-open, 15-minute default occupancy rule. Badge is advisory: confirm still revalidates. Expired means draft TTL elapsed, not the event's scheduled time.
- `sourceType`: `TEXT`, `IMAGE`, `DOCUMENT`, `VOICE`, `MIXED`, or `ATTACHMENT` (unknown). Based on latest attachment-bearing user message in the thread, not latest reply. New messages persist only source type metadata alongside existing attachment IDs; older messages resolve source from still-live owned attachments if available, otherwise `ATTACHMENT`. Existing text-only review flows cannot be distinguished retrospectively. UI may map these to icons and localize dates/status labels.

Example (illustrative):

```json
{"success":true,"data":[{"idConversation":"11111111-1111-4111-8111-111111111111","title":"Belajar algoritma besok","timeZone":"Asia/Makassar","turnRevision":3,"createdAt":"2026-12-14T01:00:00.000000Z","updatedAt":"2026-12-14T01:45:00.000000Z","lastMessage":{"role":"ASSISTANT","text":"Jadwal berhasil disimpan.","createdAt":"2026-12-14T01:45:00.000000Z"},"messageCount":5,"draftCount":0,"status":"saved","hasConflicts":false,"sourceType":"TEXT"}],"pagination":{"limit":20,"offset":0,"count":1,"total":1,"hasMore":false,"nextOffset":null}}
```

No migration or new endpoint is needed for this list extension. List reads use a separate per-process rate limit (120/IP and 60/account per minute; HTTP 429 with CONVERSATION_LIST_RATE_LIMITED). Draft, busy-start and legacy-source lookups are batched per page; the owner lock remains in place. The query count is bounded independently of item count, but SQL work and response latency still depend on page size and schedule density. Old V1 threads remain isolated. History cursor pagination and immutable reviewed attachment text are separate follow-ups; this change does not remove the existing history limit or modify review/confirmation semantics.

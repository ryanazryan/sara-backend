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

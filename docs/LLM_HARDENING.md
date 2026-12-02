# SARA NLP hardening (Slices 3–6)

## Contract and behavior

Existing API endpoints and request shapes are unchanged. Supported create commands must be grounded in deterministic evidence before Gemini output can become READY. Supported date forms: hari ini, besok, lusa, YYYY-MM-DD, and weekday + depan (next occurrence strictly after the reference day). Explicit 24-hour HH:mm or zero-padded HH.mm with jam/pukul, or an unambiguous Indonesian day-part, is required for a schedule. Unsupported time expressions, explicit alternate timezone labels, ranges, alternatives, duplicates, past/invalid instants, or differences between provider output and the independently parsed name/date/time require clarification. Reminder intent is recognized by the explicit command prefix (ingatkan/ingetin/ingatin). Other phrasings may require rewording. This is an intentionally conservative limited grammar, not a universal hallucination or prompt-injection guarantee. Provider text is not executed, provider-authored issue strings are discarded, and model output cannot choose ownership or confirm a draft. No automatic fallback after provider failure: 503 NLP_UNAVAILABLE. No key: deterministic mode.

Existing IP rate limiter retained (30 parse/confirm requests per 15 minutes); parse also has 10 requests per account per 15 minutes. Limit 4 concurrent provider calls per process, 10-second timeout, 1024 max completion tokens requested, 64 KiB streamed provider response, 8192-character JSON content, 500-character input. No automatic retries. In-memory limits are per process, not a distributed/global budget. Check model-specific token parameter and live response compatibility before deployment. Configure Google project quotas/billing separately. Avoid sending actual personal/sensitive data to provider during testing.

Confirm rechecks the final start time with the same owner lock, including user overrides. Overlap at the proposed start is blocked with HTTP 409 and code SCHEDULE_CONFLICT. The client can offer a different start time and retry confirmation (for existing reminder, explicitly override reminderTriggerAt too). Preview remains advisory; no activity is inserted on parse. This deliberately tightens previous behavior; frontend must handle 409 SCHEDULE_CONFLICT. It is not a duration-based conflict engine because NLP drafts have only a start time. Existing ownership, transaction, expiry and idempotent replay retained. No migration.

## Validation

Run yarn typecheck, yarn build, yarn tsx --test tests/nlp.llm.unit.test.ts, yarn tsx --test tests/nlp.hardening.unit.test.ts, yarn qa:contract, git diff --check. Run full QA with NODE_ENV=test, DB_HOST=127.0.0.1, DB_NAME=sara_migration_test, local DB credentials, unique temporary JWT_SECRET and OTP_PEPPER, DEV_STATIC_OTP empty, LLM_API_KEY empty, NOTIFICATION_PROVIDER=mock. Dedicated new integration test mocks the provider and uses real Express and MySQL. All regression tests must target disposable local database. The existing integration test is also run in deterministic mode. Never use staging DB or real Google key for regression.

Live test is explicitly separate: after build, run node scripts/sara-llm-live-check.cjs --live with ignored .env containing valid development credentials. Uses fixed reference date for reproducibility and synthetic commands, makes up to six real requests; AI-07/08 are rejected locally. Live results depend on provider behavior and quota. AI-09 through AI-12 (conflict, confirmation, idempotency, provider failure) are covered by the new mocked HTTP/MySQL integration suite, not claimed as live provider tests.

Before merging, review source diff and OpenAPI/frontend behavior, complete CI, and obtain team approval. Do not deploy static OTP to public staging.


### Semantic acceptance follow-up (V3)

Optional null date/time values for unscheduled tasks are not missing fields. Independently resolved local date/time is provided to Gemini as trusted context, but contradictory provider dates/times remain blocked. Recognized incomplete commands remain NEEDS_CLARIFICATION even when the provider rejects intent; no time or reminder is carried into that fallback. Live checks now report expected/actual state, time, reminder and missing fields for synthetic inputs only.

### API contract and release notes (SARA_NLP_CONTRACT_V3)

The OpenAPI NLP operations now document 429 local rate limiting, 503 NLP_UNAVAILABLE, 200 identical replay, 409 schedule/state conflicts, preview schemas and validated overrides. Parse returns conflicts; read returns stored issues and optionally the confirmed result, but no conflicts array. Clarification requires rephrasing and parsing again. The frontend must handle these cases before deployment. The provider receives user command text and timezone/reference context when enabled; disclose external AI processing to users and avoid entering sensitive data. The project owner must approve provider data handling and quota/billing settings. Supported grammar remains limited; LLM output does not introduce new scheduling syntax or choose persisted fields independently. Limits are per process, not a distributed quota.

# BE-WC-31 — Image and PDF extraction V1

Optional, disabled by default. Raw binary uploads; no new database migration or dependency. Both endpoints require Bearer access token. User reviews extracted text before composing a 4–500 character command for the existing `/api/ai/parse` or conversation endpoint. Confirmation stays separate. No interpretation, activity, reminder or file is persisted by the extraction endpoints. Multi-activity parsing is a separate work package.

## HTTP contract

- `POST /api/ai/image/extract`: image/jpeg (baseline/progressive), image/png (nonanimated), image/webp (nonanimated).
- `POST /api/ai/document/extract`: application/pdf.
- Send raw file bytes, not JSON/base64 or multipart. Exact Content-Type; identity encoding. Maximum 5 MiB for either. Image dimension cap: 8192 per axis and 16 million pixels.
- HTTP 200: `{success:true,data:{sourceType:"IMAGE"|"DOCUMENT",extractedText:string,requiresReview:true}}`. Text length 1–4096 UTF-16 code units. Do not pass unreviewed text into the planner or render it as HTML. AI can omit or misread source facts. Do not assume date/time/title accuracy.
- 401 unauthorized, 413 too large, 415 unsupported media type/encoding, 422 invalid media or empty/oversized extraction, 429 rate/concurrency/provider quota, 502 invalid/incomplete provider output, 503 disabled/unavailable, 504 upstream timeout. Safe error messages; no upstream content or credentials.

## Security and operational constraints

`MULTIMODAL_ENABLED=true` opts in; reuse `LLM_API_KEY` and `LLM_MODEL`. Native Gemini `generateContent` pinned to `generativelanguage.googleapis.com`, no redirects or tools; `LLM_BASE_URL` remains text-only. Shared per-process IP budget 20/15 min, per-user 5/15 min, global 10/min; at most 2 admitted uploads and 2 upstream calls per process. 45 s total provider timeout (including a single bounded retry of transient HTTP/transport failure), 128 KiB provider response cap, 4096 output tokens. In-memory controls are not distributed rate limits. Existing global JSON limit stays unchanged. Only bounded raw parser for these endpoints; no local decompression or PDF rendering. No upload logging or file storage; provider receives original bytes (including metadata).

Media validation is lightweight container/signature validation, not a full decoder, malware scan, sanitizer or reliable PDF page count. A small PDF can be complex; page/token/cost caps beyond these limits, upload timeouts at proxy, provider retention/terms, user disclosure/consent, and operational load testing must be reviewed before shared rollout. Keep feature disabled on VPS until those decisions are made. Only synthetic non-sensitive fixtures in local live tests. Provider output is untrusted; prompt constraints are defense in depth, not a guarantee against injection or hallucination. Existing text provider settings are unchanged.

## Local smoke

Enable only in local process, not committed env. Test with synthetic PNG and PDF. Review output manually; verify no DB writes, then use existing NLP preview and confirmation if desired. Mock provider in regression. Never print the API key, provider raw errors, or private extracted text in logs.

Diagnostics: HTTP 422 `MEDIA_DIMENSIONS` identifies files exceeding 16 megapixels or 8192 pixels on either side; `MEDIA_INVALID` identifies other invalid/unsupported structures. `MEDIA_EMPTY` and `MEDIA_TEXT_TOO_LONG` retain their distinct meanings. Controller-owned codes appear in `http.completed.errorCode` without raw file contents or extracted text. V1 limits are unchanged; new conversation clients should use the V2 attachment flow described in `AI_CONVERSATION_V2.md`.

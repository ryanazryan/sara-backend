# BE-WC-33 — Voice Input V1

Voice is a transcription-only feature, not a voice conversation service. The client records a short command, sends raw WAV to POST /api/ai/audio/transcribe, reviews/edits `data.text`, and then submits text to the existing `/api/ai/parse` or conversation messages endpoint. Never create activities automatically from speech. The existing planner text limit is 4–500 characters; `fitsPlanner` indicates whether the transcript meets that length constraint, not whether its intent is valid.

- Raw `audio/wav`, RIFF PCM signed 16-bit little endian, 16 kHz, mono, 1–60 seconds, <=2 MiB. No JSON/base64, multipart, user URLs, arbitrary codecs or client-supplied duration. Client must record or convert to this format. Metadata chunks are removed before sending to the provider.
- Authenticated route; separate IP 30/15 min, account 10/15 min, instance-wide 15/min, 2 concurrent provider calls. In-memory guards are not distributed or durable daily quotas. Groq organization quotas apply separately. No automatic retry or silent fallback to another provider.
- `VOICE_ENABLED=true` and server-only `GROQ_API_KEY` required; default disabled. Fixed provider URL and model `whisper-large-v3-turbo`, language `id`. Timeout 20 seconds; bounded response. No user audio or transcript written to SARA DB, disk or logs by this route. Provider retention policies are separate; disclose external processing before recording, configure Groq Data Controls, and avoid sensitive recordings. Existing NLP/conversation storage behavior applies when users submit reviewed text.
- 200 transcript; 401 auth; 413 oversized; 415 format/encoding; 422 malformed/empty/too-long audio or transcript; 429 local/provider quota; 503 disabled or provider unavailable. Never auto-confirm a draft.
- Mock tests do not prove live provider access or transcription accuracy. Test Indonesian speech, noisy audio, silence, timestamps, proper names, and quota errors on a real mobile device before release. WAV-only intentionally limits scope; verify recording compatibility with frontend.

Local sample conversion using installed FFmpeg: `ffmpeg -i recording.m4a -t 60 -ar 16000 -ac 1 -c:a pcm_s16le voice.wav`. This conversion truncates a longer recording; prefer recording <=60 seconds in the app.

No migration, no new dependency. OpenAPI and Postman are updated; feature disabled unless configured explicitly. Do not commit API keys.

# OpenCode Project Instructions — Arabic Lecture Transcriber

## 1. Mission

Build a personal-use, Arabic-first lecture transcription web application. The user uploads university/educational recordings (typically up to 120 minutes and approximately 100 MB). The app processes audio in the browser, sends small chunks through a protected Cloudflare Worker, and saves transcripts locally.

The highest priorities, in order, are:
1. Accurate Arabic recognition (Egyptian Arabic, MSA, other Arabic dialects, and Arabic-English code-switching).
2. Reliable processing of long recordings and recovery after interruptions.
3. No exposed provider credentials and no unnecessary server-side storage.
4. Faithful verbatim text and conservative clean-up.
5. Sustainable use of free API allowances. Never promise that a provider's free tier is permanent.

This is a single-user personal tool, not a multi-tenant SaaS product. Do not add accounts, billing, subscriptions, public user uploads, analytics, or cloud transcript storage unless explicitly requested.

## 2. Required architecture

Use a monorepo with:

- `frontend/`: React + TypeScript + Vite, deployed as a static site through GitHub Pages.
- `worker/`: TypeScript Cloudflare Worker, deployed with Wrangler. It authenticates the user and proxies requests to fixed transcription providers.
- `shared/`: shared request/response types and validation schemas, if useful.
- `.github/workflows/`: GitHub Actions deployment for the frontend. Worker deployment may be a separate manually triggered workflow; never deploy secrets from an untrusted pull request.
- `docs/`: setup, architecture, provider verification, privacy, and deployment notes.

The browser owns audio metadata inspection, conversion, chunk planning, queue orchestration, transcript merging, editing, local history, recovery, and exports. The Worker must not perform audio decoding or heavy processing.

Use native browser APIs and a single-threaded `@ffmpeg/ffmpeg` / `@ffmpeg/core` build for initial client-side processing. Do not depend on `SharedArrayBuffer`, cross-origin isolation, or COOP/COEP headers because GitHub Pages does not provide arbitrary response-header configuration.

Use IndexedDB for jobs, chunk metadata, transcript text, and recovery. Do not use GitHub as a storage location for recordings or transcripts.

## 3. Audio processing requirements

Target source files:
- MP3, M4A/AAC, WAV, FLAC, OGG, and MP4 where the selected audio track can be extracted.
- Maximum target duration: 120 minutes.
- Typical source size: approximately 100 MB.

Initial conversion profile (must remain configurable and benchmarked):
- 16 kHz sample rate.
- Mono by default, after inspecting channel layout where feasible.
- MP3 at 48 kbps as the initial compact profile.
- Compare 48 kbps MP3 against 64 kbps MP3 and FLAC on the same representative lecture recordings before claiming that 48 kbps has no accuracy impact.
- Fixed chunk duration initially 15 minutes, with approximately 8 seconds of overlap.
- The chunk duration must be configurable and must be reduced if live provider tests show that 15-minute requests are not accepted or perform poorly.

Important constraints:
- Cohere's documented maximum is a 25 MB file-size limit. Do not infer a supported maximum audio duration from this limit. Validate a real 15-minute request before making it the default.
- A 15-minute 48 kbps MP3 is approximately 5.4 MB before small container/metadata overhead. Check actual output size and enforce a conservative upload limit of 24,000,000 bytes per chunk.
- The original recording must never be modified or deleted.
- Keep the original input available until all required chunks are complete. Clean temporary FFmpeg virtual-filesystem entries and JS buffers after each chunk.
- `-ss` / `-t` seeking must be tested for timing accuracy. Document whether seeking occurs before or after `-i` and why.
- Start with fixed-duration chunks plus overlap. Silence-aware snapping is a later improvement; do not let it block the first end-to-end pipeline.
- Avoid converting an entire 120-minute source to a large uncompressed WAV in memory.
- Measure actual browser memory and processing behavior with a representative ~100 MB source. `ffmpeg.wasm` can have substantial memory overhead; do not assume a guaranteed memory ceiling.
- If the 100 MB source cannot be handled reliably by the selected browser pipeline, stop and document the evidence and alternatives before silently changing the architecture.
- Detect and handle video files with multiple audio tracks. Do not silently assume the first track is the desired lecture audio; provide a track choice when practical or explain the limitation.

## 4. Provider rules

### Cohere Arabic — primary

- Fixed upstream URL: `https://api.cohere.com/v2/audio/transcriptions`
- Model: `cohere-transcribe-arabic-07-2026`
- Language for Arabic-dominant recordings: `ar`
- Send the required `file`, `model`, and `language` multipart fields. Confirm the exact API schema against the current official documentation before implementation.
- Documented file limit: 25 MB.
- Arabic model supports Arabic and English, multidialectal inputs, and code-switching.
- Cohere output does not include timestamps or speaker diarization. Never fabricate timestamps or speakers.
- The hosted API's maximum audio duration per request is not specified in the model page. Prove the selected chunk duration with an actual API test.
- Official docs: https://docs.cohere.com/v2/docs/transcribe-arabic and https://docs.cohere.com/v2/docs/audio-transcription-quickstart

### Groq Whisper — backup / timestamp provider

- Fixed upstream URL: `https://api.groq.com/openai/v1/audio/transcriptions`
- Model: `whisper-large-v3`
- Language: `ar` for Arabic-dominant recordings.
- Use the official documented multipart parameters. Verify timestamp parameters and response format against current docs before coding.
- Groq documents a 25 MB free-tier direct-upload limit and supports timestamp granularities. Do not hard-code quota numbers as permanent; read current limits from official docs and the user's dashboard.
- If SRT is requested, use Groq for every chunk in that job so the merged timeline has timestamps. Do not mix timestamp-less Cohere chunks into an SRT job.
- A prompt may contain domain vocabulary when supported by the current endpoint schema. Treat it as a hint, not a guarantee.
- Official docs: https://console.groq.com/docs/speech-to-text

### Optional text clean-up provider

- Keep clean-up behind a provider interface; Gemini is an optional first candidate.
- Do not hard-code a model ID or free quota until current official documentation is checked.
- Store any provider key only as a Worker secret.
- Clean-up is a separate text-only operation and must never overwrite the verbatim transcript.
- Never claim that a free quota is daily-refilling unless the provider's current official documentation explicitly says so.

### Provider independence

Keep provider request construction, response parsing, error mapping, and capability metadata in separate modules. UI code must not contain model-specific request logic. Model IDs and endpoints are server-controlled constants, not client-supplied URLs or arbitrary strings.

## 5. Browser-to-Worker upload contract

Preferred design: send raw audio bytes from the browser to the Worker, not browser-generated multipart data.

Example request:

```http
POST /api/transcribe/cohere
Authorization: Bearer <short-lived-session-token>
Content-Type: audio/mpeg
X-Audio-Filename: chunk-0001.mp3
X-Job-Id: <opaque-job-id>
X-Chunk-Id: <opaque-chunk-id>
X-Idempotency-Key: <unique-attempt-key>
```

The body is the raw audio Blob. The client must never send a provider API key, arbitrary upstream URL, or arbitrary model identifier.

Worker behavior:
1. Apply CORS and method/path checks.
2. Validate the short-lived session token.
3. Validate the exact allowed content type and a conservative maximum audio body size of `24_000_000` bytes.
4. If `Content-Length` exists, validate that it is an integer and does not exceed the limit. Do not rely on it: count actual bytes as the stream is forwarded and stop if the limit is exceeded.
5. Sanitize the filename; never use it as a path.
6. Map the route to a fixed provider URL and fixed model/language fields.
7. Build a multipart upstream body with a generated boundary using a streaming `ReadableStream`/`TransformStream`; do not call `request.formData()` or `request.arrayBuffer()` on the audio body.
8. Stream the provider response back, or parse only the small JSON response needed to normalize the result.
9. Return a stable, provider-neutral response schema and safe error details. Never relay provider secrets or raw internal diagnostics.

Critical implementation spike: prove that the provider accepts the Worker-generated multipart stream when the outgoing stream does not have a precomputed Content-Length. Cloudflare documents streaming request bodies, but upstream compatibility must be tested. If an upstream rejects chunked/unknown-length multipart, document the exact error and use a bounded fallback that buffers only the already-validated chunk (maximum 24 MB) if memory measurements show it is safe under the Worker 128 MB memory limit. Do not silently abandon streaming.

Do not manually set an incorrect multipart `Content-Length`. The generated boundary in the `Content-Type` header must exactly match the boundary bytes in the body.

Cloudflare limits and APIs change. Verify current Worker CPU, memory, request-body, and rate-limiting limits in official docs during implementation. In particular, keep CPU work tiny; do not hash, parse, transcode, or serialize the entire audio in the Worker.

## 6. Authentication, CORS, and secrets

Worker secrets (never commit these values):
- `APP_PASSWORD`
- `SESSION_SIGNING_SECRET`
- `COHERE_API_KEY`
- `GROQ_API_KEY`
- `GEMINI_API_KEY` (optional)

Authentication:
- `POST /api/auth/session` accepts the personal password over HTTPS.
- Validate it server-side and issue a short-lived HMAC-SHA256-signed session token.
- Include an expiry claim and reject expired, malformed, or tampered tokens.
- Use Web Crypto (`crypto.subtle`) for HMAC-SHA256; never implement cryptography manually.
- Use a constant-time comparison for fixed-size signatures where applicable.
- Keep tokens in memory or `sessionStorage` by default; do not persist the password. Do not put tokens in URLs.
- Do not describe HMAC as encryption. The token is signed, not encrypted.
- Add login brute-force protection using a currently supported Cloudflare rate-limiting/WAF mechanism when available. Document its exact deployment requirements. Do not rely on in-memory counters or eventually consistent KV as strict global rate limiting.
- CORS must allow only the exact production Pages origin and explicitly configured localhost development origins. CORS is not authentication.
- Never expose secrets in frontend bundles, logs, exceptions, GitHub Actions artifacts, or client-facing errors.

Use `.dev.vars.example` / `.env.example` containing placeholders only. Add `.dev.vars`, `.env`, secrets files, audio files, transcript exports, and benchmark recordings to `.gitignore`.

## 7. API routes and stable response schemas

Initial routes:
- `GET /api/health` — safe health response; do not reveal secret presence or values.
- `POST /api/auth/session` — create a short-lived signed session.
- `POST /api/transcribe/cohere` — raw audio input, fixed Cohere config.
- `POST /api/transcribe/groq` — raw audio input, fixed Groq config.
- `POST /api/clean` — optional text clean-up; bounded JSON text request, not audio.

Use typed schemas (e.g. Zod) for inputs and outputs. Include job ID, chunk ID, provider, model, text, status, and structured safe error code. Timestamps are optional and present only when returned by a timestamp-capable provider.

Never expose arbitrary provider passthrough endpoints.

## 8. Chunk orchestration, retries, and quota safety

- Sequential processing is the default. Do not run concurrent audio uploads initially.
- Persist each completed chunk immediately before moving to the next.
- Retry only transient failures (network errors, timeouts, 429, and selected 5xx) with capped exponential backoff and jitter; respect `Retry-After` when present.
- Do not retry 400, 401, 403, unsupported media, or oversized body errors without user action or a corrective change.
- A retry must keep the logical chunk ID but use a unique attempt/idempotency key. Do not claim provider-side exactly-once execution unless the provider supports it.
- Show that a timeout may have an unknown provider outcome; allow the user to inspect/retry rather than silently charging duplicate calls.
- Track local provider requests, audio seconds, errors, and retries. Never invent remaining quota; display “unknown” when no reliable quota endpoint exists.
- Provide pause, cancel, retry failed chunk, resume job, and export partial transcript.

## 9. Transcript merging and Arabic normalization

Keep raw provider output immutable. Create separate derived text for normalization and merging.

For comparison only:
- Unicode-normalize text.
- Remove Arabic diacritics/tashkeel and tatweel.
- Normalize Alef variants (`أ`, `إ`, `آ`) to `ا`.
- Optionally normalize `ى` to `ي` for matching.
- Do not blindly convert `ة` to `ه`; handle that as a fuzzy comparison variant only.
- Normalize whitespace and punctuation for matching without changing displayed text.

Overlap merge:
- Tokenize by Arabic-aware words while preserving punctuation and original text spans.
- Compare the suffix of chunk N with the prefix of chunk N+1.
- Find the longest sufficiently confident matching token sequence, with conservative fuzzy matching.
- Remove duplicate overlap only when confidence and minimum token count thresholds are met.
- If matching is ambiguous, retain both spans and add a manual-review flag rather than deleting speech.
- Record merge decisions, matched spans, confidence, and affected chunk IDs for debugging.
- Never let clean-up overwrite verbatim text.

## 10. Verbatim, clean transcript, and exports

Verbatim transcript:
- Preserve the recognizer's wording, repetitions, informal dialect, English terms, and technical vocabulary.
- Do not summarize, paraphrase, or silently correct.

Clean transcript:
- Separate version derived from verbatim text.
- Correct punctuation, paragraph breaks, and obvious ASR typos only when confidence is high.
- Preserve meaning, technical terms, code-switching, and all substantive content.
- Process long text in configurable sections (initial target: 1,500–2,500 words) with a small preceding-context overlap (initial target: ~100 words). Context must not be duplicated in final output.
- Ask the model to mark uncertain corrections or leave them unchanged. Never invent missing audio content.

Editor/export:
- Arabic RTL and mixed Arabic-English BiDi behavior are mandatory.
- Use `dir="auto"` for mixed-direction paragraphs where suitable and allow explicit RTL/LTR overrides.
- Support TXT and DOCX first; PDF with a verified embedded Arabic font (e.g. Amiri or Cairo) later; SRT only for jobs whose chunks all provide usable timestamps (initially Groq).
- Never fabricate timestamps for Cohere output.

## 11. Local persistence and privacy

Use IndexedDB (a small typed wrapper or Dexie is acceptable) for:
- Job metadata and source file fingerprint/metadata.
- Chunk plan and processing states.
- Completed raw chunk transcripts and provider metadata.
- Verbatim transcript and merge review flags.
- Clean transcript and edit history where practical.
- Local usage statistics.

Recovery requirements:
- Resume completed chunks without retranscribing them.
- After refresh, restore job and progress.
- If the source File/Blob is unavailable, ask the user to reselect the original file and verify it using a stable fingerprint before resuming.
- Save completed chunk results before continuing.
- Handle IndexedDB quota errors and show a clear message.
- Offer deletion of a job and all its local data.

Audio and transcripts should remain in the browser unless sent to the selected transcription/cleanup provider. Explain this clearly in the UI. Do not log or upload them to analytics.

## 12. Engineering standards

- TypeScript strict mode. Avoid `any`; use `unknown` and validate at boundaries.
- Keep provider-specific logic out of UI components.
- Keep modules small and focused; use dependency injection for fetch/API clients so they can be tested.
- Use accessible controls, keyboard support, clear loading/error states, and responsive layout.
- Arabic UI may be supported, but the first priority is a reliable English/Arabic mixed-language interface with proper RTL transcript display.
- No secrets, personal audio, ground-truth transcripts, or real user data in tests or fixtures.
- Tests must use generated/synthetic fixtures or explicitly user-supplied local fixtures kept outside Git.
- Pin package versions via the lockfile; do not blindly upgrade dependencies.
- Do not claim a task is complete until the corresponding tests pass.
- Do not skip tasks or mark them complete merely because code was written. Update `TASKS.md` with evidence and test commands.
- Before adding a library/service, explain why it is needed and prefer the smallest free option.
- Never add a paid service, payment card requirement, public audio bucket, or server-side lecture archive without explicit approval.

## 13. Required verification commands

Define these root scripts and keep them working as the project evolves:
- `npm run dev` — frontend development server.
- `npm run build` — production frontend build.
- `npm run typecheck` — TypeScript checks for frontend, worker, and shared code.
- `npm run lint` — lint all source code.
- `npm run test` — unit and integration tests.
- `npm run test:e2e` — browser end-to-end tests where configured.
- `npm run worker:dev` — local Worker.
- `npm run worker:deploy` — explicit Worker deployment command; never run automatically without the user asking.

If the repository starts without a package manager or scripts, choose npm workspaces unless there is a strong reason otherwise, document the choice, and create the scripts early.

## 14. Definition of done

The project is not complete until:
- The frontend deploys to the correct GitHub Pages subpath and loads FFmpeg worker/core assets correctly.
- Worker authentication, CORS, body validation, and secret handling are tested.
- Both provider adapters pass mocked tests and, when credentials are configured, live smoke tests.
- A real 100 MB / 120-minute recording is successfully processed or a documented, reproducible browser limitation is identified with a concrete alternative.
- Refresh/reopen recovery restores completed chunks without repeating successful API calls.
- Arabic overlap merging has tests for false positives and preserves ambiguous speech for review.
- Verbatim and clean outputs remain separate.
- TXT and DOCX export work for Arabic and mixed Arabic-English text.
- No private audio, transcript, API key, password, session token, or secret is committed.
- `TASKS.md` accurately records what is done, what remains, and evidence for completed tasks.

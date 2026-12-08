# Architecture — Arabic Lecture Transcriber

Status (2026-12-06): implementation is in progress locally. The pipeline
(conversion, Worker proxy, queue, IndexedDB persistence, merge, editor,
TXT/DOCX/PDF print-to-PDF/SRT export) exists and is covered by local tests; Phases 10–12
(accuracy benchmark, deployment, full-system validation) and a production
deployment remain open. `TASKS.md` is the authoritative task state. This is a
living document; material deviations are recorded in `docs/DECISIONS.md`.

## 1. Goals and constraints

- Personal, single-user tool for transcribing Arabic university/educational
  recordings (up to 120 minutes, roughly 100 MB).
- Arabic-first: Egyptian Arabic, MSA, other dialects, and Arabic–English
  code-switching.
- Verbatim transcript is never overwritten; clean-up is a separate derived text.
- Local-first: audio and transcripts stay in the browser except for the chunks
  explicitly sent to the selected provider.
- Free/best-effort API allowances only. Quotas are treated as unknown unless a
  verified endpoint reports them.
- No accounts, billing, analytics, or server-side transcript storage.

## 2. Components

```
┌──────────────────────────────────────────────────────────────┐
│ Browser (GitHub Pages static site, React + TypeScript + Vite) │
│                                                              │
│  File input ──► metadata inspector ──► chunk planner          │
│        │                                    │                 │
│        └──► FFmpeg.wasm (single thread) ◄────┘                 │
│                     │ 16 kHz mono MP3 chunks (+overlap)       │
│                     ▼                                         │
│              sequential job queue ──► IndexedDB (jobs, chunks, │
│                     │                   transcripts, usage)    │
│                     │ raw audio bytes                         │
└─────────────────────┼─────────────────────────────────────────┘
                      │ HTTPS, short-lived signed session
                      ▼
┌──────────────────────────────────────────────────────────────┐
│ Cloudflare Worker (auth + fixed-provider proxy)               │
│  /api/auth/session  /api/transcribe/cohere  /api/transcribe/groq │
│  /api/clean                                                    │
│  - validates session, MIME, sizes, headers                     │
│  - streams multipart by default (buffered retry only on 411)   │
│  - keeps provider keys as Worker secrets                       │
└───────────────┬───────────────────────────┬───────────────────┘
                ▼                           ▼
        Cohere Transcribe Arabic      Groq Whisper large-v3
        (primary, no timestamps)      (backup, timestamps)
```

### Frontend (`frontend/`)

- Owns: file inspection, FFmpeg conversion, chunk planning, queue orchestration,
  retry policy, merge, editing, IndexedDB persistence, exports.
- Single-thread `@ffmpeg/ffmpeg` + `@ffmpeg/core` (no `SharedArrayBuffer`, no
  COOP/COEP). GitHub Pages cannot set arbitrary response headers.
- Must work under a repository subpath (`base` in Vite), including the FFmpeg
  core/worker asset URLs.

### Shared (`shared/`)

- Zod schemas and TypeScript types for the client↔Worker contract and the stable
  provider-neutral response envelope.

### Worker (`worker/`)

- Fixed route → fixed upstream URL + fixed model/language. No client-supplied
  URLs, model IDs, or arbitrary parameters.
- Auth: `POST /api/auth/session` with the personal password, HMAC-SHA256 signed
  short-lived token via Web Crypto; constant-time comparison.
- Raw audio request body, validated by content type, `Content-Length` (when
  present) and actual streamed byte count (cap `24_000_000`).
- Streaming multipart envelope built with `ReadableStream`/`TransformStream`;
  never `request.formData()` / `request.arrayBuffer()` on audio. If (and only
  if) an upstream answers `411 Length Required`, the Worker reads the remaining
  capped audio into a `Uint8Array` once (≤24 MB), builds the whole multipart
  body, and retries with a real `Content-Length`. It does not use
  `FixedLengthStream`, and it does not auto-retry timeouts or network errors.
- Never decodes, transcodes, hashes, or logs audio bytes.

### Provider adapters

- Separate modules for request construction, response parsing, error mapping and
  capability metadata (`timestamps: boolean`, accepted MIME types, limits).
- UI never contains provider-specific request logic.

## 3. Data flow (transcription)

1. User selects a local recording. The browser reads the duration and whether
   the file carries video without uploading the file. FFmpeg stream probing and
   `-map 0:a:N` support exist in the extractor, but **no track picker is wired
   in the UI**: the app always passes no track index, so FFmpeg uses the
   container's default audio stream.
2. FFmpeg.wasm converts the file's audio to the configured profile (initially
   16 kHz, mono, MP3 48 kbps) and extracts fixed-size chunks with a small
   overlap. A converted chunk above `24_000_000` bytes is hard-rejected
   (`ChunkTooLargeError`, non-retryable); there is no automatic re-split.
3. The job (metadata, chunk plan) is written to IndexedDB before the first
   provider call.
4. Chunks are uploaded sequentially as raw bytes to the Worker with a session
   token and idempotency key. The Worker streams a multipart request to the fixed
   provider and normalizes the JSON result.
5. Each completed chunk is written to IndexedDB before the next chunk starts.
6. Raw chunk text is merged with an Arabic-aware overlap matcher. Ambiguous
   overlap is preserved and flagged for review.
7. The merged verbatim transcript can be edited and exported; clean-up is an
   optional separate derivation that never overwrites verbatim text.

## 4. Trust boundaries

| Boundary | Controls |
| --- | --- |
| Browser ↔ Worker | Session token (HMAC-SHA256, expiry), exact CORS allowlist, MIME/size/header validation. CORS is not authentication. |
| Worker ↔ provider | Provider keys only in Worker secrets; fixed upstream URLs and models; no passthrough. |
| Browser storage | IndexedDB only; `navigator.storage.persist()` is requested best-effort when the DB opens but the browser may deny it; user can delete a job and all its data; no analytics. |
| GitHub | Source only. No audio, transcripts, `.env`, `.dev.vars`, keys or session tokens. |

## 5. Known unknowns / validation exit criteria

These are tracked in `TASKS.md` and `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.

1. **Cohere maximum audio duration per request** is not documented, but a
   synthetic 15-minute / ~5.4 MB chunk was accepted live on 2026-12-04 (Cohere
   and Groq). Real-lecture revalidation remains Phase 10.
2. **FFmpeg.wasm on ~100 MB / 120 min input** was measured in one Chromium
   browser under a Pages-style subpath, including asset loading. The WASM heap
   ceiling is still unproven and needs a real-lecture memory measurement.
3. **Worker → provider streaming** was proven locally against a mock upstream
   under `wrangler dev` (chunked multipart, byte-exact). Whether Cohere and Groq
   accept a chunked multipart request is still unknown. The implemented
   fallback is 411-only: buffer the already-capped ≤24 MB body into a
   `Uint8Array` and send a real `Content-Length` (not `FixedLengthStream`).
   Timeouts and network errors after upload are not retried because the
   provider-side outcome is unknown.
4. **Free-tier quotas** for Cohere, Groq and Gemini change; they are recorded
   with source URL and date, and never presented as guaranteed.
5. **Audio profile accuracy** (48 kbps vs 64 kbps vs FLAC) requires real lecture
   audio and live ASR calls.

## 6. Non-goals

- Multi-user accounts, billing, public uploads, analytics.
- Server-side storage of audio or transcripts.
- Fabricated timestamps or speaker labels (Cohere provides none).
- Multi-thread FFmpeg / `SharedArrayBuffer` / cross-origin isolation.

## 7. Verified platform facts (2026-12-04)

Quoted from official docs; full quotes in
`docs/evidence/cloudflare-platform-verification.md`.

| Fact | Value | Consequence for this design |
| --- | --- | --- |
| Workers Free CPU per HTTP request | 10 ms | No decoding, hashing, base64, or JSON buffering of audio. Stream only. |
| Worker memory per isolate | 128 MB | A 24 MB buffered body is possible but wasteful; streaming is preferred. |
| Incoming request body (Free Cloudflare plan) | 100 MB | Our 24 MB chunk guard is well inside it. |
| Worker subrequests per invocation (Free) | 50 | One invocation per chunk upload; do not batch a whole lecture into one request. |
| HTTP-triggered wall clock | no hard limit while client connected | A long provider call is allowed. |
| `ReadableStream` as outbound body | chunked encoding, no `Content-Length` | Provider compatibility is the open question, not Cloudflare capability. |
| `FixedLengthStream` as outbound body | runtime sets `Content-Length` | Documented capability, but the current Worker does not use it; the 411 fallback sends a buffered `Uint8Array`. |
| Rate limiting rules (Free) | 1 rule, Path/Verified Bot fields, IP counting, 10 s window | Login throttling is coarse on Free; document it as best-effort. |

Also verified: GitHub Pages cannot send COOP/COEP, so the single-thread core and
`crossOriginIsolated === false` are hard requirements, not preferences.

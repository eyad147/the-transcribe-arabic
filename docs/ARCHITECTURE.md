# Architecture — Arabic Lecture Transcriber

Status: Phase 0 (discovery + proof-of-concept). This document records the intended
architecture and the unknowns that Phase 0 must close. It is a living document;
material deviations are recorded in `docs/DECISIONS.md`.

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
│  - builds streaming multipart with fixed model/language        │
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
  never `request.formData()` / `request.arrayBuffer()` on audio.
- Never decodes, transcodes, hashes, or logs audio bytes.

### Provider adapters

- Separate modules for request construction, response parsing, error mapping and
  capability metadata (`timestamps: boolean`, accepted MIME types, limits).
- UI never contains provider-specific request logic.

## 3. Data flow (transcription)

1. User selects a local recording. The browser reads metadata (duration,
   channels, sample rate, audio tracks) without uploading the file.
2. FFmpeg.wasm converts the selected audio stream to the configured profile
   (initially 16 kHz, mono, MP3 48 kbps) and extracts fixed-size chunks with a
   small overlap.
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
| Browser storage | IndexedDB only; user can delete a job and all its data; no analytics. |
| GitHub | Source only. No audio, transcripts, `.env`, `.dev.vars`, keys or session tokens. |

## 5. Known unknowns / Phase 0 exit criteria

These are tracked in `TASKS.md` and `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.

1. **Cohere maximum audio duration per request** is undocumented. A real
   15-minute request must be proven (or the chunk length reduced).
2. **FFmpeg.wasm on ~100 MB / 120 min input** must be measured in a real browser
   (peak memory, wall time, failure mode), including asset loading under a Pages
   subpath.
3. **Worker → provider streaming** must be proven. Cloudflare sends a chunked
   body when the outgoing body is an untyped `ReadableStream`; whether Cohere and
   Groq accept a chunked multipart request is unknown. A `FixedLengthStream`
   variant (exact length precomputed from the validated incoming
   `Content-Length`) is the planned fallback, with a bounded in-memory buffer as
   the last resort.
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
| `FixedLengthStream` as outbound body | runtime sets `Content-Length` | Fallback if a provider rejects chunked uploads. |
| Rate limiting rules (Free) | 1 rule, Path/Verified Bot fields, IP counting, 10 s window | Login throttling is coarse on Free; document it as best-effort. |

Also verified: GitHub Pages cannot send COOP/COEP, so the single-thread core and
`crossOriginIsolated === false` are hard requirements, not preferences.

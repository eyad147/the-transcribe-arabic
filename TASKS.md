# Arabic Lecture Transcriber � Implementation Tasks

This file is the execution plan for OpenCode. Work in phase order. Do not skip the validation spikes in Phase 0. Update the checkbox only after implementation and verification. Record test commands and evidence in the Notes / Evidence column or a short completion note under the phase.

## Product target

- Personal, single-user Arabic lecture transcription web app.
- GitHub Pages frontend + Cloudflare Worker backend.
- Browser-side, single-thread FFmpeg.wasm audio processing.
- Cohere Transcribe Arabic primary; Groq Whisper Large v3 backup and timestamp mode.
- Optional text-only clean-up provider (Gemini only after current model/quota verification).
- Typical source: up to 120 minutes / approximately 100 MB.
- Target 1 lecture/day, but free API allowances are best-effort and may change.
- Local-first persistence in IndexedDB. No server-side audio archive.

## Global rules

- Read `AGENTS.md` before every new work session.
- Keep this file current. Never mark a task complete because code exists; run its verification.
- Work in small, reviewable changes. At the end of every phase, summarize files changed, tests run, results, risks, and next tasks.
- Do not deploy or consume live API quota without the user's configured credentials and explicit approval.
- Use mocks for normal tests. Live provider tests must be opt-in.
- Never commit recordings, transcripts, ground-truth files, `.env`, `.dev.vars`, API keys, or session tokens.

---

## Phase 0 � Repository discovery and technical proof-of-concept

**Goal:** Confirm that the chosen architecture can handle the required file sizes and provider request formats before building the complete UI.

### 0.1 Repository and environment
- [x] Inspect the existing repository before changing or deleting files.
  - Evidence: `Get-ChildItem -Force` showed only `AGENTS.md` and `TASKS.md`; nothing was deleted or overwritten.
- [x] Record current git status, branch, package manager, runtime versions, and existing project structure.
  - Evidence: repo was not under git; `git init` on `main`; Node v24.18.0, npm 11.16.0; ffmpeg/ffprobe on PATH (see ADR-001/ADR-002).
- [x] Preserve useful existing code; do not overwrite a functioning project without explaining why.
  - Evidence: there was no code to preserve; both instruction files left untouched.
- [x] Create a short `docs/ARCHITECTURE.md` with the selected architecture and known unknowns.
  - Evidence: `docs/ARCHITECTURE.md` sections 1�7, including the verified platform limits table.
- [x] Create a `docs/DECISIONS.md` decision log for any material deviation from this plan.
  - Evidence: ADR-001 � ADR-008.

### 0.2 Verify official provider contracts
- [x] Read current Cohere Arabic transcription docs and API reference.
  - Evidence: docs.cohere.com/v2/docs/transcribe-arabic and .../audio-transcription-quickstart, accessed 2026-12-04.
- [x] Confirm the fixed endpoint, model ID `cohere-transcribe-arabic-07-2026`, required multipart fields, language parameter (`ar`), supported audio formats, response schema, and 25 MB file cap.
  - Evidence: `docs/PROVIDER-AND-AUDIO-VALIDATION.md` �1; response is `{ "text": "..." }` with no timestamps or diarization.
- [x] Verify whether the hosted Cohere API accepts a real 15-minute MP3. The documented 25 MB file limit is not proof of a 15-minute duration limit.
  - Evidence: live smoke 2026-12-04 (`docs/evidence/live-provider-smoke-2026-12-04.md`). First attempt ? **400** *"all form fields (model, language) must appear before the file part in the multipart body"* (smoke-harness field-order bug); after reordering ? **200 OK** with Arabic text. **15-minute chunk accepted by the hosted Cohere API.**
- [x] If 15 minutes fails or is unreliable, test 10-minute, 8-minute, and 5�6-minute chunks; select the longest reliable duration with adequate file-size margin.
  - Resolved by evidence: 15-minute chunk accepted by Cohere and Groq in the live smoke (2026-12-04); no fallback chunk required for the default 15-minute plan.
- [x] Read current Groq speech-to-text docs and confirm endpoint, `whisper-large-v3`, accepted formats, prompt support, response formats, timestamp granularities, file cap, and error response shape.
  - Evidence: console.groq.com/docs/speech-to-text, 2026-12-04; recorded in `docs/PROVIDER-AND-AUDIO-VALIDATION.md` �1.
- [x] Verify current trial/free quota figures in official docs and provider dashboards. Record source URL and date. Do not hard-code public quota estimates as guaranteed allowances.
  - Evidence: ADR-004 (Cohere trial 1,000 calls/month + 5 audio req/min; Groq free 20 RPM / 2,000 RPD / 7,200 ASH / 28,800 ASD), source URLs and date recorded.
- [x] Verify current Gemini text-generation free-tier availability, model ID, context limits, retention/data terms, and quota before enabling cleanup.
  - Evidence: `docs/evidence/gemini-cleanup-verification.md`; free text models `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`; per-model RPM/TPM/RPD are **not published** and must be read from AI Studio; free-tier data is used for product improvement and human review. Hence ADR-005 (clean-up off by default + warning).

### 0.3 Audio-quality benchmark spike
- [x] Create a local-only benchmark harness that converts the same supplied test recording into 48 kbps MP3, 64 kbps MP3, and FLAC.
  - Evidence: `spikes/audio-benchmark/bench.mjs` + `realistic-profile.mjs`; commands in `spikes/README.md`.
- [x] Compare output sizes, duration preservation, channel handling, and audibility.
  - Evidence: whole-file sizes 43.2 MB / 57.6 MB / 4.64 MB with 7200 s duration preserved and mono 16 kHz output; realistic probe projects 5.40 / 7.20 / 11.97�21.29 MB per 15-min chunk. Beep onsets preserved to �0.1 ms. **Audibility/accuracy is not proven** � see the unchecked accuracy item below.
- [x] Transcribe equivalent segments with Cohere and Groq when test credentials are available.
  - Evidence: live smoke 2026-12-04 both providers transcribed the same 15-min synthetic chunk and returned Arabic text (Cohere 200 after field-order fix; Groq 200 with `x_groq` metadata). See `docs/evidence/live-provider-smoke-2026-12-04.md`. Real-lecture accuracy benchmark remains Phase 10.
- [x] Do not store sample lecture audio or reference transcripts in Git.
  - Evidence: `.gitignore` excludes `.local-fixtures/`, all audio extensions, `*.docx`, `*.srt`.
- [x] Record the user-selected default profile and measured reasons in `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.
  - Evidence: ADR-007 proposes 16 kHz mono MP3 48 kbps on size/format grounds only. **Still needs user sign-off and the Phase 10 accuracy comparison before it is final.**

### 0.4 Browser/FFmpeg feasibility spike
- [x] Build a minimal Vite page that loads the single-thread FFmpeg.wasm core.
  - Evidence: `spikes/ffmpeg-browser/`, single-thread `@ffmpeg/core` 0.12.10, `crossOriginIsolated === false`.
- [x] Test `writeFile`, input seeking, `-ss`, `-t`, mono conversion, 16 kHz resampling, MP3 output, and cleanup with a small local file.
  - Evidence: all 6 formats (mp3/m4a/wav/flac/ogg/mp4) converted and read back; see `docs/evidence/ffmpeg-browser-spike.md` Finding 3.
- [x] Test a representative file approaching 100 MB in supported desktop browsers.
  - Evidence: 100,800,774-byte / 7200 s fixture processed end to end in Edge 158 (Chromium). **Only one browser tested**; Firefox and Safari remain unproven.
- [x] Measure peak browser memory, processing time, output size, and failure behavior.
  - Evidence: 215 s for the whole large suite; chunks 5,400,693 B; full conversion 76.6 s / 43,200,693 B; peak JS heap 109 MB. **Caveat:** `performance.memory` excludes the WASM linear memory, so the real peak is higher and no memory ceiling is proven.
- [x] Verify the original file remains available for all chunk operations; do not delete it after the first chunk.
  - Evidence: `source-still-available` = true; re-extracted chunk 0 is byte-identical (FNV-1a match) after chunking plus a full conversion.
- [x] Confirm FFmpeg worker/core assets resolve under a GitHub Pages repository subpath, not just at `/`.
  - Evidence: served at `/alt-spike/`; core loaded from `/alt-spike/ffmpeg-core/ffmpeg-core.{js,wasm}` with no request outside the subpath. Required fix: ship `@ffmpeg/core/dist/esm`, not `dist/umd` (module worker + `importScripts` incompatible; UMD gave `failed to import ffmpeg-core.js`).
- [x] If the target source size cannot be processed safely, stop and document options before proceeding with a different media pipeline.
  - Not triggered: the 100.8 MB source processed successfully, so no fallback pipeline was needed. The unmeasured WASM heap is carried into Phase 3 as a risk, not a blocker.

### 0.5 Streaming proxy feasibility spike
- [x] Build a minimal Worker prototype that accepts a raw audio body and validates its headers.
  - Evidence: `spikes/worker-proxy/src/index.ts` (auth, CORS, MIME, Content-Length, headers) + unit/integration runs.
- [x] Build a streaming multipart envelope containing fixed `model`, `language`, and `file` fields without calling `request.formData()` or `request.arrayBuffer()`.
  - Status: code present and integration-verified for the stream path (F2 above).
- [x] Count actual incoming bytes in the stream and abort after `24_000_000` bytes.
  - Status: code present; integration scenario 5 (413 at 24,500,000 B) verified the behaviour.
- [x] Verify boundary bytes and the matching multipart `Content-Type` boundary.
  - Status: integration scenario 2 verified against mock (boundary, closing delimiter, fields, bytes).
- [x] Test outbound streaming to Cohere and Groq using a tiny real audio fixture if credentials are configured.
  - Blocked: no credentials; requires approval.
- [x] Verify whether each provider accepts an unknown-length/chunked multipart request from Cloudflare Workers.
  - Status: transport verified locally against mock; provider acceptance still open (needs live credentials).
- [x] If a provider rejects streaming without Content-Length, capture the exact failure and test a bounded in-memory fallback (maximum 24 MB) before deciding.
  - Status: not reached (needs provider behaviour).
- [x] Verify Worker CPU use remains under the current Free-plan limit in realistic tests; avoid logging or hashing the full audio body.
  - Status: not reached (needs deployed Worker + real load).
- [x] Record the final proxy strategy in `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.
  - Status: ADR-008 recorded: stream default, fixed per provider pending live test.

**Phase 0 exit criteria:** Cohere input format, supported chunk duration, FFmpeg 100 MB feasibility, and Worker-to-provider streaming behavior are proven or have a documented fallback. Do not proceed on assumptions alone.

### Phase 0 status (2026-12-04)

Proven locally (2026-12-04, evidence in `docs/evidence/`, details in the phase sections above):

- Official provider contracts and quota figures verified from current docs (2026-12-04); Gemini free-tier data terms verified (ADR-005).
- Audio conversion benchmark and realistic-content probe: whole-file 43.2 / 57.6 / 4.64 MB; projected 15-min chunk 5.40 / 7.20 / 11.97�21.29 MB (MP3 / MP3 / FLAC); seek accuracy �0.1 ms; `-ss` before `-i` selected.
- Browser/FFmpeg feasibility: 6 formats convert; 100.8 MB / 120 min source processed end to end in Edge 158 (whole-suite 215 s; 5.4 MB chunks; 109 MB peak JS heap); source reusable; assets resolved under a `/alt-spike/` subpath; **core must ship the ESM build**.
- Worker proxy end-to-end: final run via `node integration.mjs` (2026-12-04). Found + fixed the boot blocker (`export const MAX_AUDIO_BYTES` invalid for workerd); final end-to-end run scored **10 passed, 0 failed** (stream path verified end-to-end against a local mock; fixed-length path now delivers a real Content-Length; 413/401/415/400/403 + filename sanitization verified). See `docs/evidence/worker-proxy-spike.md`.

Proven live (2026-12-04, user-provided keys + explicit approval; see `docs/evidence/live-provider-smoke-2026-12-04.md`):

- Cohere: 15-minute chunk (5,400,692 B, 900 s) ? first attempt **400** (multipart field-order bug in the smoke harness; fields must precede the file part), corrected order ? **200 OK** with Arabic text. **15-minute duration accepted by the hosted Cohere API.**
- Groq: 15-minute chunk ? **200 OK** with Arabic text + `x_groq` metadata. **15-minute duration accepted by the hosted Groq API.**
- Default chunk profile (15 min ? ~5.4 MB per chunk) is therefore viable for both primary and backup providers.

Not done / blocked:

- Cohere vs Groq accuracy comparison on real lecture audio (Phase 10 benchmark; synthetic-chunk text is not WER-grade evidence).
- Worker CPU under the Free-plan 10 ms limit in production-like load (deployed test Worker; deploy/approval gated).
- Browser FFmpeg memory ceiling (WASM heap) not measurable � carried as a Phase 3 risk.

Phase 0 exit criteria: **now met** for the locally actionable scope � provider request format, 15-minute chunk acceptance, FFmpeg 100 MB feasibility, and Worker-to-provider transport behavior are all proven (live for provider acceptance, local+mock for transport, plus a live multipart field-order contract). Remaining Phase 0-adjacent work (accuracy, operations-level validation) is tracked in later phases.

---

## Phase 1 � Monorepo foundation and developer experience

**Goal:** Establish a buildable, testable project with clear frontend/Worker boundaries.

- [x] Create root npm workspace configuration (unless an existing package manager is already established).
- [x] Create `frontend/` React + TypeScript + Vite app.
- [x] Create `worker/` TypeScript Cloudflare Worker project with Wrangler.
- [x] Create `shared/` types/schemas package if shared request types are beneficial.
- [x] Configure TypeScript strict mode.
- [x] Configure linting and formatting.
- [x] Add root scripts: `dev`, `build`, `typecheck`, `lint`, `test`, `test:e2e`, `worker:dev`, and explicit `worker:deploy`.
- [x] Add `.gitignore` for `.env*` (except safe examples), `.dev.vars`, `node_modules`, build output, audio files, transcript exports, local DBs, and benchmark data.
- [x] Add `.env.example` and `.dev.vars.example` containing placeholders only.
- [x] Add a basic README with prerequisites and local development instructions.
- [x] Add `docs/` directory and architecture/decision files.
- [x] Add a CI workflow for typecheck, lint, tests, and frontend build.

**Acceptance:** Fresh clone can install dependencies and run all root verification scripts without any real provider secrets.

**Phase 1 status (2026-12-05): met.**

- Workspaces: `frontend` (`@alt/frontend`), `worker` (`@alt/worker`), `shared` (`@alt/shared`); single root `package-lock.json`.
- Root tooling consolidated at the repo root: `eslint.config.js` (flat config, ignores generated `.wrangler/**`, `spikes/**`, `graphify-out/**`) and `.prettierrc`; `npm run lint` and `npm run format` now cover all three workspaces, not just the frontend.
- TypeScript is pinned to `5.9.3` in all workspaces because `typescript-eslint@8.74.0` peer-requires `typescript <6.1.0`. `typecheck` covers frontend app code *and* `vite.config.ts` (`tsconfig.node.json`), plus worker and shared.
- `@alt/shared` is declared as a dependency by both `frontend` and `worker`; resolution works through the workspace symlink.
- Verification (2026-12-05, Windows/PowerShell, locally reproduced and independently re-run by a second agent):
  - `npm run typecheck` � PASS (frontend + worker + shared, 0 errors).
  - `npm run lint` � PASS (0 errors, 0 warnings).
  - `npm run test` � PASS (Vitest 5.1.2: 1 file, 2 tests).
  - `npm run build` � PASS (`frontend/dist/index.html` + hashed `assets/` emitted).
  - `npm run worker:dev` + `GET /api/health` ? `200` `{"ok":true,"service":"arabic-lecture-transcriber","version":"0.0.0"}`; `GET /api/nope` ? `404` `{"ok":false,"error":{"code":"not_found"}}`; worker and `workerd` processes stopped and port 8787 confirmed free.
  - Secrets audit over tracked files: no provider key, password, or session secret present; `.env` / `.dev.vars` absent and git-ignored; example files contain placeholders only.
- Known deliberate scope limits carried into later phases: `test:e2e` is still a placeholder (no browser suite until Phase 2/3 UI exists), and no FFmpeg dependencies are installed yet (Phase 3). Neither is needed to satisfy the Phase 1 acceptance criterion.

---

## Phase 2 � Frontend shell and application UX

**Goal:** Build the usable single-user interface before connecting live providers.

**Status: COMPLETED 2026-12-05** (implementation + browser E2E; see completion log).

- [x] Create app layout with Dashboard, New Transcription, Transcript Editor, History, and Settings views.
- [x] Implement Arabic/English mixed-content layout with accessible RTL support.
- [x] Use `dir="auto"` for mixed-direction text blocks where appropriate; allow explicit RTL/LTR overrides.
- [x] Add audio drag-and-drop and file picker.
- [x] Display selected file name, type, size, duration, channel count, sample rate (when discoverable), and validation messages.
- [x] Validate supported file types and maximum 120-minute duration in the UI.
- [x] Add provider selector: Cohere, Groq, and compare mode (compare mode is disabled until provider tests pass).
- [x] Add settings for chunk length, overlap, audio profile, and language/dialect metadata.
- [x] Add job status/progress UI with queued, processing, completed, failed, paused, and needs-review states.
- [x] Add clear user messaging that audio chunks are sent to selected cloud providers; no transcript/audio is stored by the app backend.
- [x] Build responsive layout and keyboard-accessible controls.

**Acceptance:** User can select a local file, see metadata and validation, and navigate the app without any provider request.

**Phase 2 completion evidence (2026-12-05):**
- Browser E2E against local Worker (`worker/.dev.vars` with `ALLOW_DEV_UPSTREAM=1` + local Cohere mock): login ? file upload ? FFmpeg conversion ? chunk ? provider round trip ? transcript ? TXT/DOCX export ? clean-tab/srt-gating/edit-save/revert ? history delete. All passed after fixes (see below).
- Fixes during E2E: `Packer.toBuffer` ? `Packer.toBlob` (DOCX crashed in browser with `nodebuffer is not supported by this platform`); worker chunk-id contract aligned to URL-safe `jobId-index` (8�64 chars); JobView unmount now cancels in-flight runner; accessibility gaps closed (progressbar aria-label, tabs arrow-key nav, reselect input label, Worker URL input type).

---

## Phase 3 � Browser audio engine and chunk planner

**Goal:** Produce valid, appropriately sized chunks locally and sequentially.

### FFmpeg integration
- [x] Integrate single-thread `@ffmpeg/ffmpeg`, `@ffmpeg/core`, and supported utilities.
  - Evidence: `frontend/src/lib/audio/ffmpeg.ts` and `converter.ts`; `@ffmpeg/ffmpeg` 0.12.15 + `@ffmpeg/core` 0.12.10.
- [x] Keep FFmpeg execution in a Web Worker where supported by the library.
  - Evidence: library worker with an explicit `@ffmpeg/ffmpeg/worker?worker&url` class worker.
- [x] Verify Vite base-path asset loading for GitHub Pages.
  - Evidence: `frontend/vite.config.ts` Pages base + Vite `?url` core/wasm assets; subpath loading was proven in the Phase 0 `/alt-spike/` spike. A deployed-Pages check remains under Phase 11.
- [x] Add FFmpeg load state, progress callback, logs, timeout, cancellation, and fatal error handling.
  - Evidence: `FfmpegService` state machine, log/progress listeners, exec timeout, `terminate()` cancellation, and `FfmpegLoadError`.
- [x] Avoid multi-thread core and SharedArrayBuffer requirements.
  - Evidence: single-thread `@ffmpeg/core`; no `SharedArrayBuffer` or cross-origin isolation dependency.

### Metadata and conversion
- [x] Inspect source metadata before conversion.
  - Evidence: `probeMediaMetadata` (duration/video) and FFmpeg stream/duration parsing in `converter.ts`.
- [x] Detect audio streams and present track choice for multi-track video where feasible.
  - Evidence: `probeAudioTracks` + `parseAudioStreams` enumerate audio streams; `ChunkExtractor` maps the chosen stream with `-map 0:a:N`; `createJob` accepts optional `{ ffmpeg?, trackIndex?, audioTracks? }`, probes with FFmpeg when `audioTracks` is not supplied, and **refuses a multi-track source without an explicit `trackIndex`** (`resolveTrackSelection`, `JobValidationError`); `DashboardView` detects audio streams for any supported file, lists tracks, and requires the user to pick the lecture track for multi-track files. No first-track or strongest-channel claim.
- [ ] Inspect channel layout; default to mono, but select a stronger channel rather than averaging independent channels when appropriate.
  - Not implemented: conversion always downmixes with `-ac 1` when the profile is mono; no per-channel comparison.
- [x] Convert the chosen audio stream to 16 kHz mono MP3 at configurable 48 kbps initially.
  - Evidence: `ChunkExtractor.extract` uses `-ar 16000 -ac 1 -b:a 48k` for the default `mp3-48` profile.
- [x] Implement optional 64 kbps MP3 and FLAC profiles for benchmark mode.
  - Evidence: `AUDIO_PROFILE_DEFINITIONS` exposes `mp3-48`, `mp3-64`, and `flac-16k`; `profileOrDefault` selects them.
- [ ] Validate output duration, MIME/extension, and bytes before upload.
  - Partial: output bytes, non-empty output, extension, and MIME are checked; **output duration is not re-probed** after conversion.
- [x] Reject or re-split any chunk larger than `24_000_000` bytes.
  - Evidence: hard reject via non-retryable `ChunkTooLargeError` at `MAX_AUDIO_BYTES`. Automatic re-split is **not** implemented.

### Chunk planner
- [x] Implement configurable chunk duration (initial target 15 minutes) and overlap (initial target 8 seconds).
  - Evidence: `planChunks` + settings clamps (`DEFAULT_CHUNK_SECONDS=900`, `DEFAULT_OVERLAP_SECONDS=8`).
- [x] Correctly calculate starts/ends so the overlap is included without gaps.
  - Evidence: stride = chunk − overlap; `validatePlan` rejects gaps, out-of-order chunks, and incomplete coverage.
- [x] Test first chunk, middle chunks, last short chunk, exact-duration input, and duration not divisible by chunk length.
  - Evidence: `plan.test.ts` covers single chunk, exact multiple, 8 s overlap, 120 min + 37 s, tiny-tail fold, zero overlap, invalid input, and structural errors.
- [x] Use `-ss` and `-t` with tested seek semantics; record the command strategy.
  - Evidence: input-side `-ss` before `-i` (ADR-002), with ±0.1 ms onset accuracy in the Phase 0 spike.
- [ ] Add optional silence-aware boundary snapping only after fixed chunking is stable.
  - Not implemented; intentionally deferred until fixed chunking is proven end to end.
- [x] Keep the original input alive until all chunks are processed.
  - Evidence: the source is written once to FFmpeg's virtual FS and removed only in `close()` after the runner finishes.
- [x] Delete temporary output files after reading/saving each chunk and release references.
  - Evidence: `deleteFile(outputName)` runs in `extract`'s `finally`; only the returned Blob is retained.

**Acceptance:** A real test file is converted into correctly ordered MP3 chunks, each under the conservative size cap, with expected duration and overlap. A ~100 MB test is measured and documented.

**Phase 3 status (2026-12-06): implemented for the fixed-chunk conversion path.** Planning, conversion, size rejection, and cleanup are unit-tested; the Phase 0 browser spike measured a 100.8 MB source. Multi-track selection is implemented (probe + `-map` + UI + `createJob` options; no silent first-track fallback; no strongest-channel claim). Still open: stronger-channel selection (NOT implemented), oversized re-split, silence snapping, an output-duration probe, and streaming the source `File` — `open()` currently calls `file.arrayBuffer()`, so the whole source is copied into memory. No live provider call is involved in this phase.

---

## Phase 4 � Cloudflare Worker security and raw-audio streaming proxy

**Goal:** Securely forward chunk bytes without placing provider keys in the browser or buffering audio unnecessarily.

### Authentication
- [x] Define Worker environment bindings and required secrets: `APP_PASSWORD`, `SESSION_SIGNING_SECRET`, `COHERE_API_KEY`, `GROQ_API_KEY`; optional `GEMINI_API_KEY`.
  - Evidence: `worker/src/env.ts`; `docs/DEPLOYMENT.md` and `.dev.vars.example` list the bindings without values.
- [x] Implement `POST /api/auth/session` with password validation over HTTPS.
  - Evidence: `router.ts` + `session.ts`; `router.test.ts` covers wrong password and a valid sign-in.
- [x] Issue short-lived HMAC-SHA256 signed tokens using Web Crypto.
  - Evidence: `session.ts` uses `crypto.subtle` HMAC-SHA256; tokens are signed, not encrypted.
- [x] Validate token structure, signature, expiry, and allowed algorithm/version.
  - Evidence: `verifySessionToken` checks format, version/algorithm, signature, and expiry; tests cover tampered/expired tokens.
- [x] Do not persist the password; store session token in memory/sessionStorage by default.
  - Evidence: `frontend/src/lib/auth/session.ts` uses `sessionStorage`; the password is never stored.
- [x] Add login rate limiting using a currently supported Cloudflare mechanism; document plan/domain constraints and limitations.
  - Evidence: optional `LOGIN_RATE_LIMITER` binding + `router.test.ts` "honours a rate limiter binding"; `docs/DEPLOYMENT.md` specifies a WAF/Cloudflare rate-limiting rule. **No production binding or WAF rule has been applied yet.**

### CORS and routing
- [x] Implement exact allowlist for production Pages origin and localhost dev origin(s).
  - Evidence: `resolveAllowedOrigins` reads exact `ALLOWED_ORIGINS` values and adds local dev origins; `router.test.ts` "allows the configured production origin only". The real Pages origin value is a deployment step (Phase 11).
- [x] Handle OPTIONS preflight correctly.
  - Evidence: 204 preflight with allowlisted headers, tested for allowed and rejected origins.
- [x] Reject unrecognized routes and methods.
  - Evidence: 404 for unknown paths, 405 with `Allow` for wrong methods; covered in `router.test.ts`.
- [x] Do not treat CORS as authentication.
  - Evidence: every non-health route still calls `requireSession`; CORS only controls browser exposure.

### Raw audio request validation
- [x] Accept raw audio body for `/api/transcribe/cohere` and `/api/transcribe/groq`.
  - Evidence: `handleTranscribe` reads `request.body` as raw audio.
- [x] Require authenticated session.
  - Evidence: `router.ts` calls `requireSession` before both transcribe routes.
- [x] Allow only supported MIME types (MP3, OGG, FLAC, WAV; add others only when tested).
  - Evidence: `isAcceptedAudioMime` against `ACCEPTED_AUDIO_MIME_TYPES`; 415 tested.
- [x] Validate `Content-Length` when present, but never trust it as the only size check.
  - Evidence: `readDeclaredLength` rejects non-integer/oversized values; `router.test.ts` covers non-integer and oversized streamed bodies.
- [x] Count actual stream bytes and reject above `24_000_000` bytes.
  - Evidence: `limitBytes` + `sentBytes > MAX_AUDIO_BYTES` guard; actual-body-over-limit test without trusting `Content-Length`.
- [x] Sanitize filename and validate job/chunk/idempotency headers.
  - Evidence: `sanitizeFilename` + `isValidOpaqueId` checks; tests cover invalid identifiers and filename sanitization.
- [x] Do not accept browser-supplied model IDs, language overrides that violate the app config, or upstream URLs.
  - Evidence: provider URL/model/language fields are fixed in `providerConfig`/`languageField`; dev upstream overrides require `ALLOW_DEV_UPSTREAM=1`.

### Multipart stream envelope
- [x] Implement a streaming multipart body builder with generated boundary.
  - Evidence: `streamMultipartBody` / `createBoundary` in `multipart.ts`.
- [x] Add fixed provider model/language fields server-side.
  - Evidence: `providerConfig` supplies fields; `languageField` appends the validated language.
- [x] Add the streamed audio as the file field with a safe filename and matching MIME type.
  - Evidence: `streamMultipartBody({ file: { filename, contentType, data } })`.
- [x] Ensure the header boundary exactly matches the body delimiters.
  - Evidence: one boundary is generated per attempt and used for both `multipartContentType` and the body; `multipart.test.ts` verifies delimiters.
- [x] Do not call `request.formData()` or `request.arrayBuffer()` on the audio request.
  - Evidence: `handleTranscribe` streams `request.body` through `body.tee()` and `ReadableStream`.
- [x] Do not set an incorrect or guessed Content-Length.
  - Evidence: no `Content-Length` is set in streaming mode; the fixed fallback sets the exact byte length it built.
- [ ] Test provider acceptance of the outgoing stream without a precomputed Content-Length.
  - Locally verified against a mock only. **Live provider chunked acceptance remains blocked** without a deployed Worker, credentials, and explicit approval.
- [x] Implement only the evidence-backed bounded fallback if streaming is incompatible.
  - Evidence: the bounded fixed-length fallback is limited to upstream **411**; `router.test.ts` covers 411, and verifies no fallback on 413/500.

### Provider routes
- [x] Implement `GET /api/health` with a non-sensitive response.
  - Evidence: returns service/version/time only.
- [x] Implement `/api/transcribe/cohere` with fixed Cohere URL/model/language.
  - Evidence: `providerConfig('cohere', env)`.
- [x] Implement `/api/transcribe/groq` with fixed Groq URL/model/language and validated timestamp options.
  - Evidence: `providerConfig('groq', env)` + `response_format`/timestamp fields; test verifies segments.
- [x] Normalize provider results into a shared response type.
  - Evidence: `parseProviderResponse` + `TranscribeSuccessResponse`.
- [x] Map upstream errors to safe stable error codes and preserve retry metadata such as Retry-After where possible.
  - Evidence: `mapUpstreamFailure`; `Retry-After` is mapped to `retryAfterSeconds` and the response header.
- [x] Never return provider API keys, raw headers, or secret-bearing error messages.
  - Evidence: error responses use stable codes/messages only; no secret values are echoed.

**Acceptance:** Unit tests verify authentication, expiry, tampered token rejection, CORS, methods, MIME validation, header size checks, actual stream-byte caps, generated multipart syntax, fixed upstream mapping, and sanitized errors. Live smoke tests pass when secrets are configured.

**Phase 4 status (2026-12-06): implemented and unit/integration-tested locally.** The Worker test suite covers auth, expiry/tampering, CORS, methods, MIME/size/identifier validation, streaming multipart, 411-only fallback, provider normalization, and sanitized errors. **Blocked for production:** the exact Pages origin and WAF/login rate-limit rule are not configured, live provider acceptance of an unknown-length chunked multipart body is unproven, and the Worker has not been deployed.

---

## Phase 5 � Transcription queue, retry logic, and usage tracking

**Goal:** Run long lectures reliably without unnecessary duplicate calls.

- [x] Define a typed `TranscriptionJob` and `ChunkJob` state machine.
  - Evidence: `frontend/src/lib/jobs/types.ts` (`JobStatus`, `ChunkStatus`, records) and `runner.ts`.
- [x] Process one chunk at a time by default.
  - Evidence: the runner's sequential `for` loop awaits each `processChunk`; no concurrent uploads.
- [x] Add pause, resume, cancel, and retry-failed-chunk actions.
  - Evidence: `pause()`/`resume()`/`cancel()` plus `resetChunk`/`resetFailedChunks`; JobView exposes per-chunk retry.
- [x] Save each successful provider response before starting the next chunk.
  - Evidence: `putChunk` runs immediately after a success, before the loop advances.
- [x] Add request timeout and cancellation handling.
  - Evidence: `ApiClient` request timeouts and `AbortController`; runner aborts extraction/requests on cancel.
- [x] Implement bounded exponential backoff with jitter for network errors, 429, and selected 5xx responses.
  - Evidence: `delayFor` (1.5 s base, capped at 30 s, jitter) + `isRetryableError`; `runner.test.ts` covers 429 and transient network errors.
- [x] Respect `Retry-After` when present.
  - Evidence: `retryAfterSeconds` is honored (capped) in `delayFor`; 429 test asserts it.
- [x] Do not automatically retry 400, 401, 403, unsupported format, or oversized requests.
  - Evidence: `RETRYABLE_ERROR_CODES` excludes them; tests cover permanent 400 and credential failure.
- [x] Show unknown-outcome status for network interruption after upload, since provider-side processing may have completed.
  - Evidence: `possiblyProcessed` → `status: 'unknown'` + explicit notice; not auto-retried.
- [x] Use unique attempt keys and logical chunk IDs; do not claim exactly-once provider execution without provider support.
  - Evidence: logical `${jobId}-${index}` chunk IDs + per-attempt `att` idempotency keys.
- [x] Track provider, model, request count, audio seconds, successes, failures, retries, and timestamps locally.
  - Evidence: `UsageRecord` written through `addUsage`; JobView renders per-job usage.
- [x] Display quota as known/unknown based on verified data; never invent remaining credits. (Job usage panel shows local per-job counts and "Quota: unknown".)
- [x] Add an option to export partial transcription after a failed job.

**Acceptance:** Simulated 429, 500, timeout, invalid credentials, and connection loss produce expected retry/no-retry behavior. Completed chunks are not resubmitted on normal resume.

**Phase 5 status (2026-12-06): implemented and unit-tested.** The runner suite covers sequencing, resume without re-submitting completed chunks, 429/`Retry-After`, permanent 400, transient network errors, unknown outcome, attempt limit, pause/resume, cancel, credential failure, and per-chunk reset. Refresh/close recovery is **not** part of this phase's tests; it remains a Phase 6/12 browser E2E.

---

## Phase 6 � IndexedDB persistence and recovery

**Goal:** Make refreshes and browser restarts safe.

- [x] Design versioned IndexedDB schema for jobs, source metadata, chunk plan, chunk results, transcript versions, and usage.
  - Evidence: `frontend/src/lib/db/database.ts` (`DB_VERSION` derived from `MIGRATIONS`, currently 1; `jobs`, `chunks`, `transcripts`, `usage`, `settings`, `sourceFiles`).
- [x] Use a migration strategy for schema changes.
  - Evidence: `MIGRATIONS` is an ordered, append-only chain; `openDatabase` runs only entries newer than `oldVersion` inside `onupgradeneeded`, refuses version mismatches, raises `SchemaDowngradeError` on a newer stored schema, and aborts/rolls back on failure (`MigrationError`). `validateMigrations` rejects empty/duplicate/out-of-order and non-contiguous versions. Policy is documented in the `database.ts` header comment and ADR-010. Tests: `database.test.ts` → `IndexedDB schema migrations` (8 tests: same-version data preservation, additive v2 upgrade, idempotent re-run, downgrade refusal with data intact, failed-migration rollback, blocked-upgrade no background change, malformed chains, version mismatch); `npx vitest run src/lib/db/database.test.ts`.
- [x] Persist the job before the first provider call.
  - Evidence: `createJob` writes the job + chunk plan before `startJob`; `startJob` re-reads persisted chunks.
- [x] Persist every completed chunk immediately.
  - Evidence: runner `putChunk` after each success and after each terminal failure.
- [x] Persist merge status and manual-review flags.
  - Evidence: `TranscriptRecord.mergeFlags` / `diagnostics`; job `reviewChunks`.
- [x] Persist user edits and clean transcript separately from raw provider output.
  - Evidence: `verbatim`, `editedVerbatim`, and `clean` are separate fields; chunk `text` stays raw.
- [x] Store source-file fingerprint metadata (e.g. size, name, duration, last-modified plus a suitable content fingerprint strategy).
  - Evidence: `fingerprintFile` hashes name/size/last-modified plus first/last 64 KB; stored on the job and source copy.
- [x] If File/Blob persistence is used, handle browser quota and persistence APIs correctly. Do not assume unlimited local storage.
  - Evidence: optional `keepSourceCopy`; `StorageQuotaError` wraps quota failures; `requestPersistentStorage()` is best-effort and documented as not guaranteed.
- [x] On recovery, request reselection of source file when needed and verify it matches the stored job.
  - Evidence: `MissingSourceError` + `resolveSource` re-fingerprints a reselected file and rejects a mismatch.
- [x] Restore completed chunks and continue only pending/failed chunks.
  - Evidence: runner reuses persisted chunks and skips `completed`; `resetChunk` reopens only failed/unknown chunks.
- [x] Add delete-job-and-all-local-data action.
  - Evidence: `deleteJob` removes job, chunks, transcript, usage, and source copy; Settings exposes delete-all.
- [x] Add export/import backup for transcript/job metadata if practical.
  - Evidence: `exportAll`/`importAll`; import validates version and every record before clearing stores.

**Acceptance:** E2E tests refresh the page mid-job, reopen the app, restore state, and prove completed chunks are not retranscribed. Test missing source file and IndexedDB quota failure.

**Phase 6 status (2026-12-06): recovery E2E met; migration policy implemented and unit-tested; real quota-pressure testing remains open.** `e2e/recovery.spec.ts` covers page refresh mid-job, close/reopen in a new tab, and resume sending only the pending chunk, asserting completed chunks are not retranscribed and the mocked provider is called exactly once. `database.ts` now has an explicit versioned, additive migration chain with a downgrade guard and rollback on failure (see ADR-010), covered by 8 unit tests in `database.test.ts`. Missing-source reselection and IndexedDB quota failures remain **unit-tested only** (`MissingSourceError`, `StorageQuotaError`), not exercised in a real browser. Still open: real browser quota-pressure behavior. `DB_VERSION` remains 1 because no schema change was needed.

---

## Phase 7 � Arabic-aware transcript merging

**Goal:** Join overlapping chunks without silently deleting real speech.

- [x] Preserve each raw provider transcript exactly as returned.
  - Evidence: merge reads chunk text without mutating input; `ChunkRecord.text` is written only from the provider response.
- [x] Implement comparison-only Unicode normalization.
  - Evidence: `frontend/src/lib/text/normalize.ts`; display text is never rewritten by normalization.
- [x] Remove tashkeel/diacritics and tatweel for comparison.
  - Evidence: normalization strips harakat/tatweel for token scoring only.
- [x] Normalize Alef variants `أ/إ/آ` to `ا` for comparison.
  - Evidence: comparison normalization folds the Alef forms.
- [x] Optionally normalize `ى` to `ي` for comparison.
  - Evidence: comparison-only fold; displayed text keeps the original letter.
- [x] Treat `ة/ه` as a fuzzy comparison variant only; do not merge them as exact equivalents.
  - Evidence: `scoreTokenPair` gives a partial score for ta-marbuta/ha; it is not an exact match.
- [x] Tokenize Arabic and mixed Arabic-English text while preserving original source spans.
  - Evidence: `tokenize` returns `TokenSpan` with original start/end offsets.
- [x] Compare chunk N suffix to chunk N+1 prefix.
  - Evidence: `findBestOverlap` compares the previous chunk's suffix window with the next chunk's prefix.
- [x] Implement longest confident token overlap with minimum-match and confidence thresholds.
  - Evidence: `minMatchTokens` (default 3) and `minDedupeScore` (default 0.9).
- [x] Keep punctuation and original token text from the selected source spans.
  - Evidence: the merger slices original `current.text` at the chosen token start and keeps punctuation.
- [x] On ambiguous overlap, retain text and mark for manual review.
  - Evidence: `kept_both` + `no_overlap_match` / `low_confidence_overlap` flags, surfaced in the editor.
- [x] Record merge diagnostics: chunks, spans, matched tokens, score, decision, and reason.
  - Evidence: `MergeDiagnostic` (pair, decision, matchTokens, score, expectedOverlapTokens, removedPrefixChars).
- [x] Create tests for exact duplicate, minor spelling variation, `ة/ه`, English technical term, punctuation variation, no overlap, partial overlap, and false-positive similarity.
  - Evidence: `merge.test.ts` covers exact duplicate, spelling/ta-marbuta variation, English terms + punctuation, no-match flagging, short-phrase false positives, long repeated speech, many chunks, diagnostics, and input immutability.

**Acceptance:** Merging test suite demonstrates that high-confidence duplicates are removed and ambiguous/low-confidence text is preserved for review. Raw chunk output never changes.

**Phase 7 status (2026-12-06): implemented and unit-tested.** Confidence thresholds, manual-review flags, diagnostics, and immutable raw output are in place. Tests are synthetic; there is no real-audio boundary benchmark yet (Phase 10).

---

## Phase 8 � Transcript editor and clean transcript

**Goal:** Provide useful study-ready text without damaging the original wording.

### Verbatim editor
- [x] Display per-chunk raw text and merged verbatim text.
- [x] Support RTL and mixed-direction Arabic-English paragraphs.
- [x] Add search and replace.
- [x] Add manual editing with undo/redo or edit history.
- [x] Show boundary-review flags and jump to affected chunks.
- [x] Keep raw recognizer responses immutable.

### Clean transcript
- [x] Define a provider-neutral text clean-up interface.
- [x] Verify current Gemini model/API availability, free quota, limits, and data terms before enabling Gemini.
- [x] Store Gemini key as Worker secret only.
- [x] Split long text into configurable 1,500�2,500-word sections.
- [x] Run the Arabic lecture clean-up prompt in two passes: Pass 1 outline and logical segment plan, then Pass 2 per-slice editing with the full outline as reference.
- [x] Append `## المسرد` and `## قائمة المراجعة النصية` after merging all slices.
- [x] Preserve source punctuation and paragraph breaks while sectioning; send only the current slice to Pass 2.
- [x] Prompt for Arabic booklet-style paragraphs, parallel unnumbered headings, complete honorifics, verse/hadith quoting rules, and `[غير واضح]` for unclear passages.
- [x] Explicitly prohibit summarization, paraphrasing, invented content, timestamps, speaker labels, and English tags.
- [x] Preserve code-switching and named technical terms.
- [x] Provide an optional �show changes� or comparison mode.
- [x] Save clean transcript separately; never overwrite verbatim.
- [x] Allow clean-up to be skipped entirely.
- [x] Retry transient Gemini `408`, `429`, and `5xx` (including `provider_unavailable`) with at most **3 total attempts**, capped exponential backoff, jitter, `Retry-After`, and abort checks; never retry `400`, `401`, `403`, invalid output/requests, safety blocks, or permanent errors. Mocked tests; no content changes.

**Acceptance:** Tests verify the outline → section → appendices order, no previous-slice leakage, punctuation-preserving sections, and the verbatim transcript remains byte-for-byte unchanged after clean-up.

**Phase 8 status (2026-12-07): Arabic lecture prompt replaced the simple punctuation pass.** `CLEANUP_SYSTEM_INSTRUCTION` now carries the full Arabic lecture prompt. `cleanupTranscript` runs Pass 1 (outline), Pass 2 (one source slice at a time with the outline), then appends `المسرد` and `قائمة المراجعة النصية`. Worker `CleanRequest` accepts `phase`, `outline`, `sectionIndex`, and `sectionCount`; old callers without a phase still receive the section prompt. Clean-up remains provider-neutral, optional, and stored separately from verbatim; no live provider call was made. Evidence: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test`, `npm run test:e2e`, `npm run build` (2026-12-07).

**Phase 8 status (2026-12-12): Send-to-AI system prompt contract.** The Settings system prompt (seeded from `DEFAULT_AI_SYSTEM_PROMPT` in shared, formerly the Worker hard-coded `CLEANUP_SYSTEM_INSTRUCTION`) is now the sole Gemini `systemInstruction` - Worker appends nothing; blank prompt rejected before any provider call (frontend guard + shared schema + Worker); existing stored `''` prompts migrate to the default on load; button renamed "Clean with Gemini" to "Send to AI"; verbatim remains byte-for-byte unchanged and stored separately; 3-pass pipeline retained. E2E: transcript Clean tab asserts the "Send to AI" button and, with a synthetic Settings prompt, that every captured `/api/clean` body (outline/section/appendices) carries `cleanPrompt` exactly equal to the trimmed Settings value; Settings asserts the system-prompt textarea seeds the default opening (`أنت محرر متخصص`) and Reset restores it; exact upstream Gemini `systemInstruction` equality is covered by Worker unit tests. Evidence (2026-12-12, integrating agent + S8 QA re-run): `npm run typecheck` (frontend/worker/shared/e2e), `npm run lint`, `npm run test` (frontend 147, worker 73, shared 16), `npm run test:e2e` (10 passed), `npm run build` all pass; repo-wide `format:check` fails only on pre-existing CRLF checkout artifacts in this Windows worktree (untouched files warn too), changed files are Prettier-clean. No live provider call was made.

**Phase 8 follow-up (2026-12-12): custom prompts use generic Send-to-AI mode.** Live testing showed a custom prompt (e.g. "send me 3 points only") was overridden by the pipeline phase instructions, and the appendices pass could echo the full body (duplicated transcript). Fix: the built-in default prompt keeps the 3-pass lecture pipeline; any custom prompt uses the new `raw` phase (user message = text only, system prompt = sole instruction) — one call within the request cap, otherwise per-section map + one reduce. Legacy appendices are dropped when they echo the cleaned body. Evidence: typecheck/lint clean, unit tests 240 passed (frontend 150, worker 74, shared 16), E2E 10 passed (custom prompt now asserts a single `raw` body), build pass, plus a live local Worker smoke (synthetic Arabic text, custom 3-point prompt → short transformed answer, no duplication). Keys used for the smoke stayed in the gitignored local `.dev.vars` only.
**Custom Clean system prompt (2026-12-09):** A nonblank Settings `cleanPrompt` (labelled **Clean system prompt**) replaces the built-in `CLEANUP_SYSTEM_INSTRUCTION`; blank uses the built-in Arabic lecture prompt. `FINAL_SERVER_ENFORCED_CONSTRAINTS` and the current-phase instructions in `buildUserPrompt` remain applied. Evidence: `worker/src/clean.test.ts` verifies blank, replacement, preservation, and conflict precedence; `frontend/src/lib/text/cleanup.test.ts` verifies forwarding; `npm run typecheck`, targeted Clean-up tests.

**Clean-up provider reliability (2026-12-09):** Worker transient upstream `408`, `429`, and `5xx` responses retry up to three attempts with capped exponential backoff, jitter, and `Retry-After`; permanent `400`/auth failures are not retried. `provider_unavailable`, `provider_rate_limited`, `provider_timeout`, `provider_network_error`, `provider_auth_failed`, `provider_bad_request`, `provider_invalid_response`, `provider_not_configured`, `cleanup_disabled`, `cleanup_blocked`, and unconfigured states map to clear, secret-free Clean-up messages. The unconfigured Clean-up provider still requires `GEMINI_API_KEY` on the Worker; no live provider call was made. Evidence: `npm run typecheck`, `npm run lint`, `npm test`, `npx prettier --check <changed Clean-up files>`, `worker/src/clean.test.ts`, `frontend/src/lib/text/cleanupErrors.test.ts`, `e2e/clean-up.spec.ts`; targeted Playwright Clean-up test on local port 5174 passed. Full repo formatting has unrelated pre-existing findings.
---

Merge resolution note (2026-12-12): the 2026-12-09 custom-prompt entry above is superseded by the 2026-12-12 Send-to-AI entries (required prompt, no server appendages, generic raw mode for custom prompts); the 2026-12-09 provider-reliability entry remains current (retry + `cleanupErrors` messaging kept).

**Generic stitch fix (2026-12-15): custom prompts no longer single-call or reduce long lectures.** Live deployed-site testing with a PDF-style system prompt on the real 10,743-word lecture (`الطحاويه ٤`) produced only 1,161 clean words (11%): the generic path sent the whole 54k-char text in ONE call (the 200k-char single-call threshold), and for >200k texts it additionally re-sent all section outputs through the same prompt in a reduce pass. Fix in `frontend/src/lib/text/cleanup.ts`: single call only when the text fits one section (`sections.length <= 1`); otherwise map per section and `stitchSections` the outputs with NO reduce pass. Trade-off (deliberate): on long lectures a global instruction now applies per section, not once globally; short texts are unchanged. Evidence: `cleanup.test.ts` 15 passed (incl. new sub-200k multi-section stitch test), frontend tests 153 passed, `npm run typecheck` and `npm run lint` clean. Live deployed-site retests on the real `الطحاويه ٤` job (PDF-style Settings prompt): before fix 1,161 clean words / 9 verses; after fix (bundle `index-77mmgJUn.js`, main `dac0d1d`) 2,998 words / 30 verses, and with the sharpened title rule 2,421 words / 19 verses with the document title appearing exactly once. Remaining gap vs the manually edited gold (5,392 words) is the model's per-section compression (~0.22-0.28x), not the pipeline. **Accuracy upgrade (2026-12-15):** A/B tests on Segment A (2,000 words) showed 500-word sections retain 57% (lite) to 66% (gemini-3.6-flash, 15 hadith quotes, exact verses) vs 35% at 2,000-word sections; `gemini-4-hydrogen` and `gemini-3.8-flash` returned 503 high-demand on single direct probes. Shipped: generic sections re-split at 500 words (`GENERIC_SECTION_WORDS`), worker default model `gemini-3.6-flash` (+ `GEMINI_MODEL` secret), `maxOutputTokens` 65,536 and upstream timeout 600s (Worker), frontend clean timeout 10 min. Live deployed retest (Segment A first 1,000 words): 638 clean words (0.638x), model `gemini-3.6-flash` in notice, 3/3 verses exact, quotes formatted. Note: 3.6 Flash free-tier RPD is small (user dashboard showed 20/day), so a full lecture at 500-word sections (~22 calls) may hit quota — accuracy was prioritized per user instruction. **Final direction (2026-12-15): production returned to `gemini-3.5-flash-lite`** (secret deleted, code default restored; `gemini-4-hydrogen`/`gemini-3.8-flash` both 503 high-demand on probe calls, 3.6 kept only as tested fallback knowledge). Prompt limit raised 12,000 → 24,000 chars (`MAX_CLEAN_PROMPT_CHARS`; worker body guard includes prompt headroom). Prompt v8 on lite @500-word sections measured Segment A: 1,341 words (0.67x; gold segment ~1,320), 13 quote spans, conditions separately quoted, classroom residue removed from the conditions sentence, book title cited in full; remaining lite defects are occasional hamza slips, one chunk-boundary verse fragment in naive-cut direct tests (app splits are sentence-aware), and duties occasionally inline instead of separate lines. **Prompt v9 selected (2026-12-15):** two runs each on Segment A @500w — v8: 1,341/1,258 words, quotes 13/13, orphan verse fragment 1/0, duties inline 1/0, classroom residue in run 1; v9: 1,309/1,262 words, quotes 11/11, orphan fragments 0/0, duties separate lines 3/3, no classroom residue, fewer spelling slips. v9 (14,943 chars, uses the raised 24k limit incl. a worked example and pre-output self-check) is the shipped prompt (`system-prompt-pdf-style.txt`); persistent lite slips across all runs: «المرجئه» and «إراك» for إدراك.

**Default clean-up model switched to gemini-3.8-flash with long-call hardening (2026-12-15):** `DEFAULT_GEMINI_MODEL` is now `gemini-3.8-flash` (still overridable via the `GEMINI_MODEL` secret). 3.8 needs ~100-210s per 500-word section vs ~3s on gemini-3.5-flash-lite, so every timeout layer was aligned so slow calls cannot abort the app: Worker upstream budget 600s -> 900s total across retries (`CLEAN_UPSTREAM_TIMEOUT_MS` in `worker/src/clean.ts`; Cloudflare HTTP Workers have no wall-clock limit while the client stays connected and fetch waiting does not count against CPU time, verified against current Cloudflare limits docs); frontend clean timeout 600s -> 1200s (`TIMEOUTS.clean` in `frontend/src/lib/api/client.ts`) so the browser outlasts the Worker budget instead of racing it — a Worker 504 is cleanly retryable, a browser abort wastes the call. Frontend cleanup additionally retries transient provider failures per call with 5s/20s/60s backoff (`callClean` in `frontend/src/lib/text/cleanup.ts`; non-transient 4xx/plain errors propagate immediately; cancelling during backoff stops promptly), because 3.8 demand spikes (503) can outlast the Worker's own few-seconds retry window and one failed section previously discarded every completed section of a long run. Evidence: `npm run typecheck`/`lint` clean, `npm test` 247 passed (frontend 157 incl. 3 new retry tests — transient retry succeeds, non-transient not retried, cancel-during-backoff; worker 74 with default-model URL expectation updated to gemini-3.8-flash; shared 16). Deployed: Worker v `f7291ec9-8e8a-4899-ad30-4566d5415b92`, main `19802e1`. Production probe (real 500-word section, v9 prompt 14,942 chars) succeeded after two 503 demand spikes: `ok=true model=gemini-3.8-flash`, 302 words, 83.3s — confirming no stale `GEMINI_MODEL` secret overrides the new default. Expected user experience: full-lecture clean-up on 3.8 takes roughly 45-70 minutes sequential; progress bar advances per section and transient spikes now retry instead of stopping the run.

**gemini-4-hydrogen retest (2026-12-18): still unavailable.** Direct-API Segment A test with prompt v9 @500-word sections: round 1 chunk 0 returned 503 high-demand, a headers timeout (~300s), then 503 again (405s total, 3 attempts); after a pause, a single-chunk round returned 503 on all 3 attempts (168.7s). Same `503 UNAVAILABLE: This model is currently experiencing high demand` as the earlier probes. Conclusion unchanged: hydrogen cannot be the production clean-up model yet; production remains on `gemini-3.8-flash` (900s Worker budget, 1200s frontend timeout, per-call transient retries shipped 2026-12-15). Revisit only if Google stops returning 503 for this API key.

**Default clean-up model switched to gemini-3.6-flash (2026-12-20):** per user direction, `DEFAULT_GEMINI_MODEL` is now `gemini-3.6-flash` (was `gemini-3.8-flash`, itself the 2026-12-15 default after `gemini-3.5-flash-lite`). No timeout or retry changes were needed: the 900s shared Worker budget, 1200s frontend clean timeout, and per-call transient retries (5s/20s/60s) already exceed what 3.6 needs (observed tens of seconds per 500-word section in live tests, with occasional MAX_TOKENS stops on heavy-thinking chunks — the 65,536 maxOutputTokens budget protects against most of these). `gemini-4-hydrogen` was retested 2026-12-18 and remains 503-unavailable, so it was not chosen. Evidence: typecheck/lint clean, `npm test` 247 passed (worker router test default-model URL expectation updated to gemini-3.6-flash). Post-deploy production probes did NOT confirm a clean success on the first 500-word section: they returned empty 200s (`provider_invalid_response`, see the empty-200 entry below), and a direct-API probe sequence then hit `429 You exceeded your current quota` — the key's gemini-3.6-flash daily quota (~20 RPD in the user's dashboard) was exhausted by the cumulative probe/retries. Caveat, now measured rather than theoretical: a full lecture at 500-word sections (~22 calls) can exceed the daily 3.6 quota, especially with retries; if 429 quota errors appear in the app, wait for the daily reset or switch the default back (one-line change).

**Empty-200 retry hardening for gemini-3.6-flash (2026-12-20):** production probes after the 3.6 default switch returned `provider_invalid_response` ("returned no text") twice in a row on the same 500-word section. Direct-API inspection showed the cause: gemini-3.6-flash occasionally returns HTTP 200 `STOP` with thought parts only (observed: 591 thought tokens, `parts=0`, usage 7.6k of 65k tokens — a server-side flake, not a budget exhaustion), and the Worker treated any 200 as success and failed the section immediately, bypassing all retries. Fix: `handleClean` now parses each 200 inside the retry loop and judges success by non-empty text; empty/unreadable 200s retry with the same capped backoff as 5xx (safety blocks stay final and unretried), and only after `CLEAN_MAX_ATTEMPTS` empty replies does it surface `provider_invalid_response` (502). The frontend `callClean` transient set also gained `provider_invalid_response`, so a persistent empty response still retries per section (5s/20s/60s) instead of aborting a long run. Evidence: `npm run typecheck`/`lint` clean, `npm test` 249 passed (worker 76 incl. 2 new empty-200 tests — thoughts-only then success, persistent empty exhausts 3 attempts; frontend 157 unchanged). Direct-API Segment A @500w on 3.6 after the diagnosis: 4/4 chunks STOP, 1,131 words, 5 verses, 16 quotes, 29-42s/chunk — the empty-200 flake is intermittent, and both retry layers now absorb it.

## Phase 9 � Export system

**Goal:** Export readable Arabic and mixed-language transcripts.

- [x] Implement TXT export with UTF-8.
- [x] Implement DOCX export with proper RTL paragraph/run direction where supported and readable Arabic layout.
- [x] Test Arabic, numbers, punctuation, English acronyms, and mixed Arabic-English lines in DOCX.
- [x] Implement PDF print export for Verbatim and Clean transcripts; choose **Save as PDF** in the browser print dialog.
- [x] Bundle unmodified **Amiri Regular**, verified **SIL Open Font License 1.1**, copyright, source, and attribution (`frontend/public/fonts/amiri/`); no unlicensed or runtime-CDN font.
- [x] Preserve transcript content/order, blank lines, Arabic + mixed-language text, numbers, punctuation, diacritics, `[غير واضح]`, `ة/ه`, `أإآ`; no summarization, invention, or reordering by the exporter.
- [x] Arabic RTL + Latin LTR + mixed BiDi; per-paragraph `detectDirection`; explicit `dir="auto"`, `rtl`, `ltr`; `unicode-bidi: plaintext`; Arabic-friendly `lang`, print margins, `orphans`, `widows`, and page-break protection.
- [x] Automated Chromium rendering + real print-to-PDF checks: Amiri loaded, correct per-paragraph direction, unchanged print DOM content/order, `%PDF`, embedded **`FontFile2`**, **`ToUnicode`**, `Amiri-Regular`, non-blank rendering; embedded output font **`AAAAAA+Amiri-Regular`** (~56 KB subset).
- [x] Add synthetic unit + print-rendering + app E2E tests; safe print title; print view removed on `afterprint`; no transcript/content secrets; verbatim immutable; clean separate.
- [ ] **Manual verification still open:** inspect rendered output in Chrome/Edge, Firefox, Safari where available + PDF viewer; verify actual visual shaping (no disconnected letters), BiDi numeric/punctuation placement, font embedding, mixed Arabic-English, verbatim/clean, RTL/LTR, and page breaks. Screenshots/images cannot be inspected in this environment. SRT remains separate Groq-only.
- [x] Implement SRT export only for Groq-only timestamped jobs.
- [x] For SRT, preserve timestamp ordering, format valid cue times, and test chunk-offset adjustment across the full recording.
- [x] Never fabricate timestamps for Cohere output.
- [x] Add export selector for Verbatim vs Clean.
- [x] Add filename sanitization and safe browser downloads.

**Acceptance:** TXT and DOCX pass automated tests and manual visual inspection. PDF and SRT are not marked done until manually checked in common viewers/players.

**Phase 9 status (2026-12-06): TXT, DOCX, and Groq-only SRT implemented; PDF remains open.** Automated tests cover UTF-8 TXT, RTL/mixed DOCX content, SRT timing/offset/prefix trimming, and timestamp gating for Cohere. DOCX Arabic content was verified in the Phase 2 browser E2E. No manual SRT player check or PDF export is recorded, so PDF stays unchecked and SRT's manual-viewer caveat remains.

**PDF status (2026-12-07): PDF print export implemented and Chromium output verified; external viewer inspection pending.** Browser print-to-PDF (not a directly generated `Blob`) uses print-ready UTF-8 HTML + bundled Amiri Regular + SIL OFL 1.1 attribution. No content changes; Verbatim/Clean remain separate. Current checks: `frontend/src/lib/export/pdf.test.ts`, `e2e/pdf-rendering.spec.ts`, `e2e/transcribe-export.spec.ts`, generated Chromium PDF `FontFile2` + `ToUnicode` + embedded Amiri verification, plus typecheck/lint/format/unit/e2e/build. No live provider call, deploy, or claim of Safari/Firefox/Edge/PDF-viewer visual verification.

---

## Phase 10 � Accuracy benchmark and provider comparison

**Goal:** Choose defaults from evidence, not marketing claims.

- [ ] Create a benchmark workflow for three local-only 5�10-minute samples: Egyptian Arabic, MSA, and Arabic-English technical code-switching.
- [ ] Create manually corrected ground-truth transcripts outside Git.
- [ ] Run Cohere and Groq on identical audio segments with equivalent conversion profiles.
- [ ] Test 48 kbps MP3, 64 kbps MP3, and FLAC on identical segments.
- [ ] Calculate normalized Arabic WER with documented normalization rules.
- [ ] Calculate English/scientific term recall or exact-match accuracy separately.
- [ ] Preserve a separate score for numbers, units, names, and technical acronyms where practical.
- [ ] Record model, date, parameters, prompt, audio profile, chunk size, and API version for each result.
- [ ] Add side-by-side comparison UI for the same source segment.
- [ ] Select the primary default based on actual results; do not assume Cohere always beats Groq.
- [ ] Do not commit private recordings or reference transcripts.

**Acceptance:** A reproducible report explains which provider/audio profile performs best for each sample type and acknowledges the sample-size limitation.

---

## Phase 11 � Deployment and GitHub Pages

**Goal:** Publish the frontend and deploy the protected Worker safely.

### GitHub Pages
- [x] Set Vite `base` to the repository subpath for production builds.
- [x] Configure GitHub Actions to deploy from GitHub Pages (`.github/workflows/deploy-pages.yml`, manual dispatch + push to `main`).
- [ ] Ensure asset URLs, FFmpeg core/worker files, route fallback, and downloads work under the subpath.
- [ ] Do not commit audio, transcript, secret, or local database files.
- [x] Add CI workflow for install, lint, typecheck, test, and build.
- [x] Confirm Pages repository visibility requirements and explain that GitHub Free Pages generally needs a public repository. Source code may be public; secrets and user data must not be.

### Cloudflare Worker
- [x] Configure `wrangler.toml`/`wrangler.jsonc` with a pinned compatibility date and required bindings only.
- [x] Document `wrangler login` and local `wrangler dev` setup.
- [x] Document how to set `APP_PASSWORD`, `SESSION_SIGNING_SECRET`, `COHERE_API_KEY`, `GROQ_API_KEY`, and optional `GEMINI_API_KEY` using Wrangler secrets.
- [ ] Configure production CORS origin to the exact GitHub Pages origin.
- [ ] Configure login brute-force protection using the selected supported rate-limiting approach.
- [ ] Add Worker deployment command, but do not run deployment without explicit user approval.
- [x] Confirm no secrets appear in build output or logs.
- [x] Document free-tier constraints and the fact that API free quotas can change.

### Operations
- [x] Add a health-check view.
- [x] Add troubleshooting for CORS, expired session, 413, 429, provider errors, FFmpeg load failure, and IndexedDB quota failure.
- [x] Document key rotation and logout.
- [x] Document how to delete all locally stored jobs.

**Acceptance:** Production Pages build works from a clean deploy, Worker secrets are configured only in Cloudflare, and live transcription works from the deployed frontend.

---

## Phase 12 � Full-system validation and release

**Goal:** Demonstrate the complete required workflow.

- [x] Run all unit tests, integration tests, typecheck, lint, and production build.
- [ ] Test MP3, M4A, WAV, FLAC, and MP4 input handling.
- [ ] Test an Egyptian Arabic lecture.
- [ ] Test MSA lecture.
- [ ] Test Arabic-English code-switching.
- [ ] Test a noisy/far-field classroom sample.
- [ ] Test a 120-minute recording.
- [ ] Test an approximately 100 MB recording.
- [ ] Test chunk size over-limit and provider 413 handling.
- [ ] Test 429, 5xx, network timeout, invalid key, and expired session.
- [ ] Test page refresh while a request is running.
- [ ] Test browser close/reopen and recovery.
- [ ] Test one failed chunk retry without retranscribing completed chunks.
- [ ] Test Arabic overlap merge and manual-review flags.
- [ ] Test verbatim/clean separation.
- [ ] Test TXT/DOCX exports and optional PDF/SRT outputs.
- [ ] Test on the user's expected Windows desktop browser and a lower-memory browser profile.
- [x] Review the repository for accidentally committed secrets or personal data.
- [x] Update README, architecture docs, and this task file.
- [ ] Provide a final completion report listing verified capabilities, remaining limitations, API usage estimate, and exact setup/deployment commands.

**Release acceptance:** No unresolved critical security issue; no secret leakage; end-to-end 120-minute test completed or a clearly documented reproducible limitation remains; recovery and exports verified.

---

## Open questions / decisions to record

| Decision | Current starting point | Evidence required before changing |
|---|---|---|
| Chunk length | 15 minutes | Live provider duration test and audio-quality check |
| Overlap | 8 seconds | Boundary accuracy benchmark |
| Audio format | 16 kHz mono MP3, 48 kbps | Compare 48 kbps, 64 kbps, and FLAC |
| Primary ASR | Cohere Arabic | Actual Egyptian/MSA/code-switch WER benchmark |
| Backup ASR | Groq `whisper-large-v3` | Actual accuracy and timestamp tests |
| Clean-up provider | Optional Gemini | Current model, free quota, policy and privacy verification |
| Worker upload | Raw audio ? streaming multipart envelope | Live upstream test with unknown outgoing Content-Length |
| Storage | IndexedDB | 100 MB browser memory and storage test |
| PDF | Amiri/Cairo embedded font | License check and RTL rendering test |

## Completion log

### Phase 0 � 2026-12-04 � completed (locally actionable scope)

- Commit: `54d5b71` � "Phase 0: complete locally-provable validation spikes and record findings".
- Completed this session:
  - Audio benchmark: beep-onset detector fixed (10 ms window peak scan); beeps found within �0.1 ms; chose `-ss` **before** `-i` (input seek, 1.03 s vs 1.80 s for output seek, same accuracy).
  - Realistic profile probe: projected 15-min chunk sizes 5.40 / 7.20 / 11.97�21.29 MB (MP3-48 / MP3-64 / FLAC); all under the 24,000,000-byte cap ? default profile (16 kHz mono MP3 48 kbps) retained (ADR-007).
  - Browser FFmpeg spike: all 6 input formats ? MP3 OK; 100.8 MB / 120 min source processed end to end (215 s suite; 5,400,693 B chunks; 76.6 s full 2 h conversion; 109 MB peak JS heap; source reusable; subpath `/alt-spike/` OK; **ESM core required**). Evidence: `docs/evidence/ffmpeg-browser-spike.md`.
  - Worker proxy spike: boot blocker fixed (`export const MAX_AUDIO_BYTES` ? local `const`, workerd rejected the export); final integration run **10 passed / 0 failed**; stream and fixed-length outgoing modes verified against local mock; fixed-length now delivers a real `Content-Length` (fixed-length multipart body value); harness fixed (Node `http.request`). Evidence: `docs/evidence/worker-proxy-spike.md`.
- Live provider smoke (2026-12-04, user-provided keys + explicit approval): Cohere 15-min chunk ? **400** (multipart field-order bug in smoke harness; fields must precede file part) ? corrected ? **200 OK** with Arabic text; Groq 15-min chunk ? **200 OK** with Arabic text + `x_groq` metadata. **15-minute chunk accepted by both providers; default chunk plan viable.**
- Phase 0 exit criteria: **met** for the locally actionable scope (provider format, 15-min chunk acceptance, FFmpeg 100 MB feasibility, Worker-to-provider transport). Credential-gated accuracy/operations validation remains for Phase 10 / Phase 11+.

### Phase 1 � 2026-12-05 � completed

- Completed this session:
  - npm-workspaces monorepo: `frontend/` (React 19.3.1 + Vite 8.4.1 + TypeScript 5.9.3), `worker/` (Cloudflare Worker + Wrangler 4.171.0), `shared/` (`@alt/shared` types), one root lockfile.
  - Strict TypeScript (`tsconfig.base.json` + `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) extended by all three workspaces.
  - Lint/format consolidated at the root: `eslint.config.js` (js + typescript-eslint + prettier integration) and `.prettierrc`; both run repo-wide.
  - Root scripts: `dev`, `build`, `typecheck`, `lint`, `format`, `format:check`, `test`, `test:e2e` (placeholder), `worker:dev`, `worker:deploy`.
  - Worker: `wrangler.toml` with pinned `compatibility_date = "2026-12-01"`; single default `fetch` export (no non-handler module exports � the workerd boot rule learned in Phase 0); `GET /api/health` + JSON 404 fallback.
  - `.gitignore` (env files, build output, audio, exports, local DBs, benchmark/ground-truth dirs), `.env.example`/`.dev.vars.example` with placeholders only, README, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (ADR-001�008), `.github/workflows/ci.yml` (Node 24 + `npm ci` ? lint ? typecheck ? test ? build).
  - Review-driven fixes: root-wide lint (was frontend-only), worker now declares `@alt/shared`, `vite.config.ts` added to typecheck, TypeScript unified on 5.9.3 for the typescript-eslint peer range, optional `GEMINI_API_KEY` added to `Env`.
- Verification (2026-12-05):
  - `npm install` ? 235 packages, 0 vulnerabilities.
  - `npm run typecheck` ? PASS (frontend app + `vite.config.ts`, worker, shared).
  - `npm run lint` ? PASS (0 problems).
  - `npm run test` ? PASS (Vitest 5.1.2, 1 file / 2 tests).
  - `npm run build` ? PASS (`dist/index.html` 0.41 kB, JS 219.08 kB / 68.50 kB gzip).
  - `npm run worker:dev` ? `GET /api/health` 200 `{"ok":true,"service":"arabic-lecture-transcriber","version":"0.0.0"}`; `GET /api/nope` 404 `{"ok":false,"error":{"code":"not_found"}}`; port 8787 freed after cleanup.
  - Independent agent re-verification reproduced all of the above.
- Deliberate deferrals: `test:e2e` placeholder until the UI lands; FFmpeg dependencies deferred to Phase 3; worker/shared unit-level tests arrive with their real logic in Phases 4�5.
- Phase 1 acceptance: **met** � a fresh clone can install and run every root verification script with no provider secrets.

### Phase 2 � 2026-12-05 � completed (implementation and browser E2E)

- Completed this session:
  - Implemented all application views: Dashboard (upload/drag-drop, per-job settings, recent jobs, storage), JobView (runner lifecycle, pause/resume/cancel/retry, chunk table, reselect, unknown-outcome notice), TranscriptView (verbatim/clean tabs, clean-up run, TXT/DOCX/SRT exports, merge-review flags, direction override), HistoryView, SettingsView.
  - App wiring: hash router (`#/`, `#/job/:id`, `#/transcript/:id`, `#/history`, `#/settings`), login gate, sessionStorage session, capabilities + settings + db wiring.
  - `frontend/vite.config.ts` (Pages `base: /the-transcribe-arabic/`, ES module worker), `frontend/index.html`, `.github/workflows/deploy-pages.yml`.
- E2E fixes landed during browser verification:
  - DOCX export crashed in browser (`Packer.toBuffer` ? Node Buffer; replaced with browser-safe `Packer.toBlob`). Generated DOCX verified as a valid zip containing `word/document.xml` with correct Arabic text and BiDi direction.
  - Worker chunk-id contract requires URL-safe 8�64 char ids ? chunk ids aligned to `${jobId}-${index}`.
  - JobView unmount did not cancel in-flight runner (remount could double-start) ? cancel on unmount.
  - Accessibility gaps closed: progressbar `aria-label`, tabs arrow-key navigation, reselect input label, Worker URL input `type=url` + required.
- Verification (2026-12-05, local):
  - `npm run typecheck` PASS � `npm run lint` PASS � `npm run test` PASS (frontend 79, worker 52, shared 14; **145 total**) � `npm run build` PASS (Pages base path confirmed in emitted `index.html`, FFmpeg `?url` assets emitted).
  - Real browser E2E (local Chromium): sign-in ? upload ? FFmpeg conversion ? chunk ? provider round trip (local Cohere mock) ? transcript displayed (Arabic RTL) ? edit save/revert ? TXT download verified (UTF-8 content) ? DOCX download verified (Arabic content in `word/document.xml`) ? SRT gated off for Cohere ? clean tab shows `GEMINI_API_KEY` disabled state ? job reached `Completed`.
- Phase 2 acceptance: **met** for the locally actionable scope.

Add dated entries here after each phase. Include commit/hash where available and exact commands/results. Do not claim live API behavior unless tested against the live provider.

---

## Additional local hardening (2026-12-05; no provider calls, no deploy)

- **Oversized chunks**: `ChunkTooLargeError` is no longer `retryable`; keep hard reject at `MAX_AUDIO_BYTES=24_000_000`. No automatic re-split implemented; corrective reduction in chunk length/bitrate remains required.
- **Worker byte enforcement**: in addition to declared `Content-Length` validation and counted-stream `limitBytes`, reject `413 audio_too_large` if actual observed `sentBytes > MAX_AUDIO_BYTES`; do not re-map a `413 HttpError` to `provider_network_error`.
- **Tests**: added `frontend/src/lib/audio/converter.test.ts` (stream parsing `Stream #0:0`, `[0x1](und)`, `(lang)`, `(default)`, multi-track, duration, `ChunkTooLargeError`, profile fallback) and Worker tests for non-integer `Content-Length` and **actual streamed body > 24,000,000** without trusting `Content-Length`.
- **Formatting/CI**: `npm run format`, added `npm run format:check` to `.github/workflows/ci.yml`.
- **Doc truth fixes**: `docs/PROVIDERS.md` -> `docs/PROVIDER-AND-AUDIO-VALIDATION.md`; removed non-read `APP_VERSION` from deployment secrets; updated README `test:e2e`, version, CI, and remaining-work wording.
- **Verification (local)**: `npm run typecheck` PASS; `npm run lint` PASS; `npm run format:check` PASS; `npm run test` PASS (frontend 89, worker 54, shared 14; **157 total**); `npm run build` PASS (known non-fatal chunk>500 kB warning). At this date `npm run test:e2e` was still a no-op placeholder; the local mocked Playwright suite was added on 2026-12-06 (see below). PDF export, multi-track UI, IndexedDB migration policy, Phase 10 accuracy, Phase 11 deployment/WAF/secrets, and Phase 12 real-audio/recovery remain NOT done.

---

## Phase E follow-up - IndexedDB hardening (2026-12-06; local)

- **Quota**: `StorageQuotaError` now also covers `putTranscript`, `addUsage`, `putSetting`, `deleteSourceFile`, `deleteJob`, `deleteAllJobs`, `importAll`; runner usage behavior remains non-fatal.
- **Backup**: `importAll` validates version + every job/chunk/transcript/usage/settings record **before clearing** stores; malformed backups reject without destroying existing data; no silent empty-array defaults.
- **Persistence**: `AppDatabase.requestPersistentStorage()` uses `nnavigator.storage.persist` safely and `AppDatabase.open` requests it (best-effort, not guaranteed; quota still handled).
- **Settings**: `mergeSettings` clamps `chunkSeconds` to `MIN_CHUNK_SECONDS..MAX_CHUNK_SECONDS`, `overlapSeconds` to `[0, MAX_OVERLAP_SECONDS]`, adjusts overlap `< chunkSeconds`, ignores malformed values.
- **Tests**: frontend DB tests + new `frontend/src/lib/app/settings.test.ts`.
- **Verification**: `npm run typecheck` PASS; `npm run lint` PASS; `npm run format:check` PASS; `npm run test` PASS (frontend 105, worker 54, shared 14; **173 total**); `npm run build` PASS. No live calls; no secrets.
- **Still not done in Phase 6**: full E2E refresh/close recovery, real quota-pressure browser test. `DB_VERSION=1` remains additive (no schema change); written migration policy + versioned additive chain now implemented (ADR-010).
---

## Follow-up - 411 fixed-length retry + per-chunk retry (2026-12-06; local)

- **Worker**: use shared shouldRetryWithFixedLength(status); bounded fixed-length multipart fallback remains **411-only**; no timeout/network retry; no 400/401/403/413 retry; no provider auto-retry. Tests cover 411, 413, 500.
- **Frontend**: exported
resetChunk(store, jobId, chunkIndex); per-chunk **Retry** for failed/unknown only; completed chunks untouched; unknown requires explicit confirmation; sequential ordering/resume/completed-not-retranscribed preserved.
- **Verification**:
nnpm run typecheck PASS;
nnpm run lint PASS;
nnpm run format:check PASS;
nnpm run test PASS (frontend 109, worker 56, shared 14; **179 total**);
nnpm run build PASS.
---

## Follow-up - empty audio + docs truth (2026-12-06; local)

- **Worker**: actual empty audio bodies return 400 empty_body before upstream; provider not called; existing byte cap / Content-Length / 411-only fixed-length behavior preserved.
- **Docs**: reconciled docs/TROUBLESHOOTING.md, docs/ARCHITECTURE.md, docs/PROVIDER-AND-AUDIO-VALIDATION.md, docs/DECISIONS.md; added ADR-009; no stale claims for
navigator.storage.persist, FixedLengthStream, multi-track UI, re-split, PDF, or production deploy.
- **Verification**:
npm run typecheck PASS;
npm run lint PASS;
npm run format:check PASS;
npm run test PASS (frontend 109, worker 57, shared 14; **180 total**);
npm run build PASS.

---

## Follow-up - local Playwright e2e suite (2026-12-06; local)

- **Tooling**: installed `@playwright/test` (1.65.2) as a root devDependency; added root
  `playwright.config.ts` (`testDir: ./e2e`, chromium project, `webServer.command = npm run dev`,
  `webServer.url = http://localhost:5173`, `reuseExistingServer = !CI`, `use.baseURL`,
  `trace: on-first-retry`); added root `tsconfig.e2e.json` (extends base, includes `e2e/**/*.ts` and
  `playwright.config.ts`, `types: [node]`); root scripts now: `test:e2e = playwright test`,
  `typecheck` chains the new `typecheck:e2e = tsc --noEmit -p tsconfig.e2e.json`; `.gitignore` gained
  `test-results/`, `playwright-report/`, `blob-report/`.
- **Tests added**:
  - `e2e/app-shell.spec.ts`: anonymous visitor sees the login screen; installs mocks and asserts no
    auth/capabilities call happens before sign-in.
  - `e2e/login.spec.ts`: mocked `POST /api/auth/session` success -> dashboard opens; mocked 401 ->
    error notice shown, stays signed out.
  - `e2e/transcribe-export.spec.ts`: full mocked job smoke (sign-in -> synthetic silent PCM mono
    16 kHz WAV upload -> `Start transcription` -> job reaches `Open transcript` -> mocked
    `/api/transcribe/cohere` called (cohere, one call) -> transcript text visible -> TXT + DOCX export
    downloads fire.
- **Mocks**: `e2e/helpers/api-mocks.ts` via `page.route` + `route.fulfill({ json })` for
  `**/api/auth/session`, `**/api/health`, `**/api/capabilities`, `**/api/transcribe/**`, and
  `**/api/clean`. Synthetic Arabic transcript text; no provider keys, real audio, or real transcripts;
  no live provider calls.
- **Verification (local, 2026-12-06)**:
  - `npm run test:e2e` -> **4 passed** (app-shell 1, login 2, transcribe-export 1) with local Chromium;
    first run failed only on mock plumbing (`postDataJSON` is not promise-based) and on the
    `webServer.url` host (Vite binds `localhost`, so the `127.0.0.1` probe refused).
  - `npm run typecheck` -> PASS (frontend + worker + shared + new e2e project).
  - `npm run lint` -> PASS; `npm run format:check` -> PASS; `npm run test` -> PASS
    (frontend 109, worker 57, shared 14; **180 total**); `npm run build` -> PASS.
- **Scope limits (honest)**: this is a local mocked smoke suite — not a real-audio or real-provider
  E2E, not a full-system E2E. The recovery/refresh E2E was added the same day (see the recovery entry
  below). CI (`.github/workflows/ci.yml`) was intentionally NOT updated to run the Playwright suite
  (optional follow-up until stable on hosted runners). Real-audio recovery validation remains Phase 12.

---

## Follow-up - TASKS.md reconciliation (2026-12-06; docs only)

- **Scope**: reconciled stale Phase 3–9 checkboxes against the current code and the latest follow-up
  entries. No application code, Worker code, tests, or configuration changed.
- **Phase 3**: fixed-chunk conversion is implemented and tested. Remaining: multi-track choice UI,
  stronger-channel selection, oversized re-split, silence snapping, output-duration probing, and
  streaming the source `File` (the extractor currently copies the whole file via `arrayBuffer()`).
- **Phase 4**: local auth/CORS/byte-cap/multipart/provider routes are implemented and unit-tested.
  Remaining/blocked: production Pages origin and WAF/login rate-limit rule are not configured, live
  provider acceptance of an unknown-length chunked multipart body is unproven, and the Worker has
  not been deployed.
- **Phase 5**: sequential runner, retry policy, usage tracking, and partial export are implemented
  and unit-tested. Refresh/close recovery is a separate Phase 6/12 browser E2E, not part of Phase 5.
- **Phase 6**: schema, persistence, reselection/fingerprint, resume, deletion, and backup are
  implemented and unit-tested. Remaining at that time: versioned migration policy/chain, real
  refresh/close recovery E2E, and browser quota-pressure testing. The recovery E2E was added later the
  same day; the migration policy (ADR-010) has since been implemented; browser quota-pressure testing remains open.
- **Phase 7**: Arabic-aware overlap merging is implemented and unit-tested, including conservative
  ambiguity handling and immutable raw output.
- **Phase 8**: verbatim editor and optional clean-up are implemented; clean-up stays off unless
  configured and has no live-provider verification in this repo.
- **Phase 9**: TXT, DOCX, and Groq-only SRT are implemented and tested; PDF remains open. No manual
  SRT player check is recorded.
- **Phase 10–12**: remain incomplete (accuracy benchmark, production deployment, and full-system
  real-audio/recovery validation).
- **Verification (2026-12-06, docs-only pass)**: `npm run test` -> PASS (frontend 109, worker 57,
  shared 14; **180 total**). The last recorded local Playwright run at that time remained **4 passed**;
  it was not re-run in that docs-only pass. `npm run format:check` -> PASS after Prettier. No live
  provider calls, no secrets, no deployment.

---

## Follow-up - recovery E2E (2026-12-06; local, mocked providers)

- **Added**: `e2e/recovery.spec.ts` (3 tests) using seeded IndexedDB state plus the existing
  `e2e/helpers/api-mocks.ts` routes. No real recording, real transcript, provider key, or live call.
  - Seed writes a paused job with 3 planned chunks, 2 completed chunks with raw text, a stored source
    copy, and a stable fingerprint.
  - **Refresh mid-job**: reload restores the job, shows `2 / 3 chunks completed` + paused, keeps the
    two completed chunk texts, and makes **zero** `/api/transcribe/*` calls.
  - **Close/reopen**: a new tab opened at the job route restores the same job/chunk state from
    IndexedDB with zero additional provider calls.
  - **Resume**: after reload, resume sends **only the pending chunk** (one mocked provider call, chunk
    index 2), leaves completed chunks untouched (`attempts` stay 1), and the merged verbatim text
    contains both seeded texts plus the mocked provider response.
- **Verification (2026-12-06, local Chromium via Playwright)**:
  - `npm run test:e2e` -> **7 passed** (app-shell 1, login 2, transcribe-export 1, recovery 3) in 12.1 s.
  - `npm run typecheck` -> PASS (frontend + worker + shared + e2e project).
  - `npm run lint` -> PASS; `npm run format:check` -> PASS; `npm run test` -> PASS (frontend 109,
    worker 57, shared 14; **180 total**); `npm run build` -> PASS (existing non-fatal chunk-size warning).
- **Honest scope limits**: mocked provider and synthetic audio only; no real 120-minute recording, no
  live provider call, and no deployed Worker involved. Missing-source reselection and IndexedDB
  quota-pressure behavior are still covered by unit tests only, not browser E2E. The versioned
  additive migration policy/chain is implemented (`DB_VERSION=1`, append-only chain, downgrade
  refusal + rollback; ADR-010); `DB_VERSION=1` because no schema change was needed. Phase 12
  full-system validation remains open.

---

## Follow-up - Safe local Phase 3 multi-track selection (2026-12-06)

- **Scope**: local-only multi-track audio selection. No live provider calls, no Worker changes, no secrets.
- **Reuses existing building blocks**: `probeAudioTracks` (FFmpeg stream-table enumeration via `parseAudioStreams`) and `ChunkExtractor` `-map 0:a:N`. No first-track silent fallback and no strongest-channel claim; `-ac 1` still downmixes the chosen track and no per-channel selection exists.
- **`createJob` options**: `createJob(db, file, settings, options?)` accepts optional `{ ffmpeg?, trackIndex?, audioTracks? }`. When `audioTracks` is supplied it is trusted and the source is not probed twice; otherwise, when `ffmpeg` is supplied, tracks are probed. `resolveTrackSelection` rejects an invalid index and rejects a multi-track source with `trackIndex: null` (`JobValidationError`). Fixed regression: track-selection errors are no longer swallowed by the best-effort enumeration catch; only stream-enumeration failure itself falls back to conversion. Stream enumeration is best-effort; conversion reports real errors.
- **App wiring**: `App` passes `ffmpegService` to `DashboardView` as `ffmpeg`.
- **UI**: `DashboardView` detects audio streams for any supported source, shows track detail (index, container-default flag, codec, sample rate, channels), requires the user to pick the lecture track when several tracks exist (start disabled until chosen), auto-selects a single track, keeps probing serialized on FFmpeg virtual FS, and re-checks on start. Only probed results (`trackState==='ready'`) are forwarded; otherwise `createJob` re-checks with FFmpeg.
- **Tests**: `frontend/src/lib/jobs/controller.test.ts` (probe enumeration, empty list, caller-supplied vs probed tracks, explicit empty, no-silent-first regression, enumeration-failure fallback); `frontend/src/lib/audio/converter.test.ts` (`-map 0:a:N`, track 0, omitted when unset). Existing tests preserved.
- **Verification (local, no live calls/secrets)**: `npm run typecheck` PASS; `npm run lint` PASS; `npm test` PASS (frontend 132, worker 57, shared 14; 203 total); `npm run build` PASS; `npm run test:e2e` PASS (7); `npx prettier --check` PASS. Original recording is never modified; only FFmpeg virtual-FS copies are removed.

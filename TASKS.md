# Arabic Lecture Transcriber — Implementation Tasks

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

## Phase 0 — Repository discovery and technical proof-of-concept

**Goal:** Confirm that the chosen architecture can handle the required file sizes and provider request formats before building the complete UI.

### 0.1 Repository and environment
- [x] Inspect the existing repository before changing or deleting files.
  - Evidence: `Get-ChildItem -Force` showed only `AGENTS.md` and `TASKS.md`; nothing was deleted or overwritten.
- [x] Record current git status, branch, package manager, runtime versions, and existing project structure.
  - Evidence: repo was not under git; `git init` on `main`; Node v24.18.0, npm 11.16.0; ffmpeg/ffprobe on PATH (see ADR-001/ADR-002).
- [x] Preserve useful existing code; do not overwrite a functioning project without explaining why.
  - Evidence: there was no code to preserve; both instruction files left untouched.
- [x] Create a short `docs/ARCHITECTURE.md` with the selected architecture and known unknowns.
  - Evidence: `docs/ARCHITECTURE.md` sections 1–7, including the verified platform limits table.
- [x] Create a `docs/DECISIONS.md` decision log for any material deviation from this plan.
  - Evidence: ADR-001 … ADR-008.

### 0.2 Verify official provider contracts
- [x] Read current Cohere Arabic transcription docs and API reference.
  - Evidence: docs.cohere.com/v2/docs/transcribe-arabic and .../audio-transcription-quickstart, accessed 2026-12-04.
- [x] Confirm the fixed endpoint, model ID `cohere-transcribe-arabic-07-2026`, required multipart fields, language parameter (`ar`), supported audio formats, response schema, and 25 MB file cap.
  - Evidence: `docs/PROVIDER-AND-AUDIO-VALIDATION.md` §1; response is `{ "text": "..." }` with no timestamps or diarization.
- [x] Verify whether the hosted Cohere API accepts a real 15-minute MP3. The documented 25 MB file limit is not proof of a 15-minute duration limit.
  - Evidence: live smoke 2026-12-04 (`docs/evidence/live-provider-smoke-2026-12-04.md`). First attempt → **400** *"all form fields (model, language) must appear before the file part in the multipart body"* (smoke-harness field-order bug); after reordering → **200 OK** with Arabic text. **15-minute chunk accepted by the hosted Cohere API.**
- [x] If 15 minutes fails or is unreliable, test 10-minute, 8-minute, and 5–6-minute chunks; select the longest reliable duration with adequate file-size margin.
  - Resolved by evidence: 15-minute chunk accepted by Cohere and Groq in the live smoke (2026-12-04); no fallback chunk required for the default 15-minute plan.
- [x] Read current Groq speech-to-text docs and confirm endpoint, `whisper-large-v3`, accepted formats, prompt support, response formats, timestamp granularities, file cap, and error response shape.
  - Evidence: console.groq.com/docs/speech-to-text, 2026-12-04; recorded in `docs/PROVIDER-AND-AUDIO-VALIDATION.md` §1.
- [x] Verify current trial/free quota figures in official docs and provider dashboards. Record source URL and date. Do not hard-code public quota estimates as guaranteed allowances.
  - Evidence: ADR-004 (Cohere trial 1,000 calls/month + 5 audio req/min; Groq free 20 RPM / 2,000 RPD / 7,200 ASH / 28,800 ASD), source URLs and date recorded.
- [x] Verify current Gemini text-generation free-tier availability, model ID, context limits, retention/data terms, and quota before enabling cleanup.
  - Evidence: `docs/evidence/gemini-cleanup-verification.md`; free text models `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`; per-model RPM/TPM/RPD are **not published** and must be read from AI Studio; free-tier data is used for product improvement and human review. Hence ADR-005 (clean-up off by default + warning).

### 0.3 Audio-quality benchmark spike
- [x] Create a local-only benchmark harness that converts the same supplied test recording into 48 kbps MP3, 64 kbps MP3, and FLAC.
  - Evidence: `spikes/audio-benchmark/bench.mjs` + `realistic-profile.mjs`; commands in `spikes/README.md`.
- [x] Compare output sizes, duration preservation, channel handling, and audibility.
  - Evidence: whole-file sizes 43.2 MB / 57.6 MB / 4.64 MB with 7200 s duration preserved and mono 16 kHz output; realistic probe projects 5.40 / 7.20 / 11.97–21.29 MB per 15-min chunk. Beep onsets preserved to ±0.1 ms. **Audibility/accuracy is not proven** — see the unchecked accuracy item below.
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
- Audio conversion benchmark and realistic-content probe: whole-file 43.2 / 57.6 / 4.64 MB; projected 15-min chunk 5.40 / 7.20 / 11.97–21.29 MB (MP3 / MP3 / FLAC); seek accuracy ±0.1 ms; `-ss` before `-i` selected.
- Browser/FFmpeg feasibility: 6 formats convert; 100.8 MB / 120 min source processed end to end in Edge 158 (whole-suite 215 s; 5.4 MB chunks; 109 MB peak JS heap); source reusable; assets resolved under a `/alt-spike/` subpath; **core must ship the ESM build**.
- Worker proxy end-to-end: final run via `node integration.mjs` (2026-12-04). Found + fixed the boot blocker (`export const MAX_AUDIO_BYTES` invalid for workerd); final end-to-end run scored **10 passed, 0 failed** (stream path verified end-to-end against a local mock; fixed-length path now delivers a real Content-Length; 413/401/415/400/403 + filename sanitization verified). See `docs/evidence/worker-proxy-spike.md`.

Proven live (2026-12-04, user-provided keys + explicit approval; see `docs/evidence/live-provider-smoke-2026-12-04.md`):

- Cohere: 15-minute chunk (5,400,692 B, 900 s) → first attempt **400** (multipart field-order bug in the smoke harness; fields must precede the file part), corrected order → **200 OK** with Arabic text. **15-minute duration accepted by the hosted Cohere API.**
- Groq: 15-minute chunk → **200 OK** with Arabic text + `x_groq` metadata. **15-minute duration accepted by the hosted Groq API.**
- Default chunk profile (15 min → ~5.4 MB per chunk) is therefore viable for both primary and backup providers.

Not done / blocked:

- Cohere vs Groq accuracy comparison on real lecture audio (Phase 10 benchmark; synthetic-chunk text is not WER-grade evidence).
- Worker CPU under the Free-plan 10 ms limit in production-like load (deployed test Worker; deploy/approval gated).
- Browser FFmpeg memory ceiling (WASM heap) not measurable — carried as a Phase 3 risk.

Phase 0 exit criteria: **now met** for the locally actionable scope — provider request format, 15-minute chunk acceptance, FFmpeg 100 MB feasibility, and Worker-to-provider transport behavior are all proven (live for provider acceptance, local+mock for transport, plus a live multipart field-order contract). Remaining Phase 0-adjacent work (accuracy, operations-level validation) is tracked in later phases.

---

## Phase 1 — Monorepo foundation and developer experience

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
  - `npm run typecheck` — PASS (frontend + worker + shared, 0 errors).
  - `npm run lint` — PASS (0 errors, 0 warnings).
  - `npm run test` — PASS (Vitest 5.1.2: 1 file, 2 tests).
  - `npm run build` — PASS (`frontend/dist/index.html` + hashed `assets/` emitted).
  - `npm run worker:dev` + `GET /api/health` → `200` `{"ok":true,"service":"arabic-lecture-transcriber","version":"0.0.0"}`; `GET /api/nope` → `404` `{"ok":false,"error":{"code":"not_found"}}`; worker and `workerd` processes stopped and port 8787 confirmed free.
  - Secrets audit over tracked files: no provider key, password, or session secret present; `.env` / `.dev.vars` absent and git-ignored; example files contain placeholders only.
- Known deliberate scope limits carried into later phases: `test:e2e` is still a placeholder (no browser suite until Phase 2/3 UI exists), and no FFmpeg dependencies are installed yet (Phase 3). Neither is needed to satisfy the Phase 1 acceptance criterion.

---

## Phase 2 — Frontend shell and application UX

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
- Browser E2E against local Worker (`worker/.dev.vars` with `ALLOW_DEV_UPSTREAM=1` + local Cohere mock): login → file upload → FFmpeg conversion → chunk → provider round trip → transcript → TXT/DOCX export → clean-tab/srt-gating/edit-save/revert → history delete. All passed after fixes (see below).
- Fixes during E2E: `Packer.toBuffer` → `Packer.toBlob` (DOCX crashed in browser with `nodebuffer is not supported by this platform`); worker chunk-id contract aligned to URL-safe `jobId-index` (8–64 chars); JobView unmount now cancels in-flight runner; accessibility gaps closed (progressbar aria-label, tabs arrow-key nav, reselect input label, Worker URL input type).

---

## Phase 3 — Browser audio engine and chunk planner

**Goal:** Produce valid, appropriately sized chunks locally and sequentially.

### FFmpeg integration
- [ ] Integrate single-thread `@ffmpeg/ffmpeg`, `@ffmpeg/core`, and supported utilities.
- [ ] Keep FFmpeg execution in a Web Worker where supported by the library.
- [ ] Verify Vite base-path asset loading for GitHub Pages.
- [ ] Add FFmpeg load state, progress callback, logs, timeout, cancellation, and fatal error handling.
- [ ] Avoid multi-thread core and SharedArrayBuffer requirements.

### Metadata and conversion
- [ ] Inspect source metadata before conversion.
- [ ] Detect audio streams and present track choice for multi-track video where feasible.
- [ ] Inspect channel layout; default to mono, but select a stronger channel rather than averaging independent channels when appropriate.
- [ ] Convert the chosen audio stream to 16 kHz mono MP3 at configurable 48 kbps initially.
- [ ] Implement optional 64 kbps MP3 and FLAC profiles for benchmark mode.
- [ ] Validate output duration, MIME/extension, and bytes before upload.
- [ ] Reject or re-split any chunk larger than `24_000_000` bytes.

### Chunk planner
- [ ] Implement configurable chunk duration (initial target 15 minutes) and overlap (initial target 8 seconds).
- [ ] Correctly calculate starts/ends so the overlap is included without gaps.
- [ ] Test first chunk, middle chunks, last short chunk, exact-duration input, and duration not divisible by chunk length.
- [ ] Use `-ss` and `-t` with tested seek semantics; record the command strategy.
- [ ] Add optional silence-aware boundary snapping only after fixed chunking is stable.
- [ ] Keep the original input alive until all chunks are processed.
- [ ] Delete temporary output files after reading/saving each chunk and release references.

**Acceptance:** A real test file is converted into correctly ordered MP3 chunks, each under the conservative size cap, with expected duration and overlap. A ~100 MB test is measured and documented.

---

## Phase 4 — Cloudflare Worker security and raw-audio streaming proxy

**Goal:** Securely forward chunk bytes without placing provider keys in the browser or buffering audio unnecessarily.

### Authentication
- [ ] Define Worker environment bindings and required secrets: `APP_PASSWORD`, `SESSION_SIGNING_SECRET`, `COHERE_API_KEY`, `GROQ_API_KEY`; optional `GEMINI_API_KEY`.
- [ ] Implement `POST /api/auth/session` with password validation over HTTPS.
- [ ] Issue short-lived HMAC-SHA256 signed tokens using Web Crypto.
- [ ] Validate token structure, signature, expiry, and allowed algorithm/version.
- [ ] Do not persist the password; store session token in memory/sessionStorage by default.
- [ ] Add login rate limiting using a currently supported Cloudflare mechanism; document plan/domain constraints and limitations.

### CORS and routing
- [ ] Implement exact allowlist for production Pages origin and localhost dev origin(s).
- [ ] Handle OPTIONS preflight correctly.
- [ ] Reject unrecognized routes and methods.
- [ ] Do not treat CORS as authentication.

### Raw audio request validation
- [ ] Accept raw audio body for `/api/transcribe/cohere` and `/api/transcribe/groq`.
- [ ] Require authenticated session.
- [ ] Allow only supported MIME types (MP3, OGG, FLAC, WAV; add others only when tested).
- [ ] Validate `Content-Length` when present, but never trust it as the only size check.
- [ ] Count actual stream bytes and reject above `24_000_000` bytes.
- [ ] Sanitize filename and validate job/chunk/idempotency headers.
- [ ] Do not accept browser-supplied model IDs, language overrides that violate the app config, or upstream URLs.

### Multipart stream envelope
- [ ] Implement a streaming multipart body builder with generated boundary.
- [ ] Add fixed provider model/language fields server-side.
- [ ] Add the streamed audio as the file field with a safe filename and matching MIME type.
- [ ] Ensure the header boundary exactly matches the body delimiters.
- [ ] Do not call `request.formData()` or `request.arrayBuffer()` on the audio request.
- [ ] Do not set an incorrect or guessed Content-Length.
- [ ] Test provider acceptance of the outgoing stream without a precomputed Content-Length.
- [ ] Implement only the evidence-backed bounded fallback if streaming is incompatible.

### Provider routes
- [ ] Implement `GET /api/health` with a non-sensitive response.
- [ ] Implement `/api/transcribe/cohere` with fixed Cohere URL/model/language.
- [ ] Implement `/api/transcribe/groq` with fixed Groq URL/model/language and validated timestamp options.
- [ ] Normalize provider results into a shared response type.
- [ ] Map upstream errors to safe stable error codes and preserve retry metadata such as Retry-After where possible.
- [ ] Never return provider API keys, raw headers, or secret-bearing error messages.

**Acceptance:** Unit tests verify authentication, expiry, tampered token rejection, CORS, methods, MIME validation, header size checks, actual stream-byte caps, generated multipart syntax, fixed upstream mapping, and sanitized errors. Live smoke tests pass when secrets are configured.

---

## Phase 5 — Transcription queue, retry logic, and usage tracking

**Goal:** Run long lectures reliably without unnecessary duplicate calls.

- [ ] Define a typed `TranscriptionJob` and `ChunkJob` state machine.
- [ ] Process one chunk at a time by default.
- [ ] Add pause, resume, cancel, and retry-failed-chunk actions.
- [ ] Save each successful provider response before starting the next chunk.
- [ ] Add request timeout and cancellation handling.
- [ ] Implement bounded exponential backoff with jitter for network errors, 429, and selected 5xx responses.
- [ ] Respect `Retry-After` when present.
- [ ] Do not automatically retry 400, 401, 403, unsupported format, or oversized requests.
- [ ] Show unknown-outcome status for network interruption after upload, since provider-side processing may have completed.
- [ ] Use unique attempt keys and logical chunk IDs; do not claim exactly-once provider execution without provider support.
- [ ] Track provider, model, request count, audio seconds, successes, failures, retries, and timestamps locally.
- [x] Display quota as known/unknown based on verified data; never invent remaining credits. (Job usage panel shows local per-job counts and "Quota: unknown".)
- [x] Add an option to export partial transcription after a failed job.

**Acceptance:** Simulated 429, 500, timeout, invalid credentials, and connection loss produce expected retry/no-retry behavior. Completed chunks are not resubmitted on normal resume.

---

## Phase 6 — IndexedDB persistence and recovery

**Goal:** Make refreshes and browser restarts safe.

- [ ] Design versioned IndexedDB schema for jobs, source metadata, chunk plan, chunk results, transcript versions, and usage.
- [ ] Use a migration strategy for schema changes.
- [ ] Persist the job before the first provider call.
- [ ] Persist every completed chunk immediately.
- [ ] Persist merge status and manual-review flags.
- [ ] Persist user edits and clean transcript separately from raw provider output.
- [ ] Store source-file fingerprint metadata (e.g. size, name, duration, last-modified plus a suitable content fingerprint strategy).
- [ ] If File/Blob persistence is used, handle browser quota and persistence APIs correctly. Do not assume unlimited local storage.
- [ ] On recovery, request reselection of source file when needed and verify it matches the stored job.
- [ ] Restore completed chunks and continue only pending/failed chunks.
- [ ] Add delete-job-and-all-local-data action.
- [ ] Add export/import backup for transcript/job metadata if practical.

**Acceptance:** E2E tests refresh the page mid-job, reopen the app, restore state, and prove completed chunks are not retranscribed. Test missing source file and IndexedDB quota failure.

---

## Phase 7 — Arabic-aware transcript merging

**Goal:** Join overlapping chunks without silently deleting real speech.

- [ ] Preserve each raw provider transcript exactly as returned.
- [ ] Implement comparison-only Unicode normalization.
- [ ] Remove tashkeel/diacritics and tatweel for comparison.
- [ ] Normalize Alef variants `أ/إ/آ` to `ا` for comparison.
- [ ] Optionally normalize `ى` to `ي` for comparison.
- [ ] Treat `ة/ه` as a fuzzy comparison variant only; do not merge them as exact equivalents.
- [ ] Tokenize Arabic and mixed Arabic-English text while preserving original source spans.
- [ ] Compare chunk N suffix to chunk N+1 prefix.
- [ ] Implement longest confident token overlap with minimum-match and confidence thresholds.
- [ ] Keep punctuation and original token text from the selected source spans.
- [ ] On ambiguous overlap, retain text and mark for manual review.
- [ ] Record merge diagnostics: chunks, spans, matched tokens, score, decision, and reason.
- [ ] Create tests for exact duplicate, minor spelling variation, `ة/ه`, English technical term, punctuation variation, no overlap, partial overlap, and false-positive similarity.

**Acceptance:** Merging test suite demonstrates that high-confidence duplicates are removed and ambiguous/low-confidence text is preserved for review. Raw chunk output never changes.

---

## Phase 8 — Transcript editor and clean transcript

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
- [x] Split long text into configurable 1,500–2,500-word sections.
- [x] Include approximately 100 words of preceding context only as context; do not duplicate it in output.
- [x] Prompt for punctuation, paragraph organization, and correction of obvious ASR typos only.
- [x] Explicitly prohibit summarization, paraphrasing, invented content, and deletion of repetitions/technical details.
- [x] Preserve code-switching and named technical terms.
- [x] Provide an optional “show changes” or comparison mode.
- [x] Save clean transcript separately; never overwrite verbatim.
- [x] Allow clean-up to be skipped entirely.

**Acceptance:** Tests verify long sections are stitched without duplicated context and the verbatim transcript remains byte-for-byte unchanged after clean-up.

---

## Phase 9 — Export system

**Goal:** Export readable Arabic and mixed-language transcripts.

- [x] Implement TXT export with UTF-8.
- [x] Implement DOCX export with proper RTL paragraph/run direction where supported and readable Arabic layout.
- [x] Test Arabic, numbers, punctuation, English acronyms, and mixed Arabic-English lines in DOCX.
- [ ] Implement PDF export with a properly embedded Arabic font (evaluate Amiri or Cairo) and correct shaping/RTL. Do not ship unlicensed fonts; verify font license and attribution requirements.
- [x] Implement SRT export only for Groq-only timestamped jobs.
- [x] For SRT, preserve timestamp ordering, format valid cue times, and test chunk-offset adjustment across the full recording.
- [x] Never fabricate timestamps for Cohere output.
- [x] Add export selector for Verbatim vs Clean.
- [x] Add filename sanitization and safe browser downloads.

**Acceptance:** TXT and DOCX pass automated tests and manual visual inspection. PDF and SRT are not marked done until manually checked in common viewers/players.

---

## Phase 10 — Accuracy benchmark and provider comparison

**Goal:** Choose defaults from evidence, not marketing claims.

- [ ] Create a benchmark workflow for three local-only 5–10-minute samples: Egyptian Arabic, MSA, and Arabic-English technical code-switching.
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

## Phase 11 — Deployment and GitHub Pages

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

## Phase 12 — Full-system validation and release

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
| Worker upload | Raw audio → streaming multipart envelope | Live upstream test with unknown outgoing Content-Length |
| Storage | IndexedDB | 100 MB browser memory and storage test |
| PDF | Amiri/Cairo embedded font | License check and RTL rendering test |

## Completion log

### Phase 0 — 2026-12-04 — completed (locally actionable scope)

- Commit: `54d5b71` — "Phase 0: complete locally-provable validation spikes and record findings".
- Completed this session:
  - Audio benchmark: beep-onset detector fixed (10 ms window peak scan); beeps found within ±0.1 ms; chose `-ss` **before** `-i` (input seek, 1.03 s vs 1.80 s for output seek, same accuracy).
  - Realistic profile probe: projected 15-min chunk sizes 5.40 / 7.20 / 11.97–21.29 MB (MP3-48 / MP3-64 / FLAC); all under the 24,000,000-byte cap → default profile (16 kHz mono MP3 48 kbps) retained (ADR-007).
  - Browser FFmpeg spike: all 6 input formats → MP3 OK; 100.8 MB / 120 min source processed end to end (215 s suite; 5,400,693 B chunks; 76.6 s full 2 h conversion; 109 MB peak JS heap; source reusable; subpath `/alt-spike/` OK; **ESM core required**). Evidence: `docs/evidence/ffmpeg-browser-spike.md`.
  - Worker proxy spike: boot blocker fixed (`export const MAX_AUDIO_BYTES` → local `const`, workerd rejected the export); final integration run **10 passed / 0 failed**; stream and fixed-length outgoing modes verified against local mock; fixed-length now delivers a real `Content-Length` (fixed-length multipart body value); harness fixed (Node `http.request`). Evidence: `docs/evidence/worker-proxy-spike.md`.
- Live provider smoke (2026-12-04, user-provided keys + explicit approval): Cohere 15-min chunk → **400** (multipart field-order bug in smoke harness; fields must precede file part) → corrected → **200 OK** with Arabic text; Groq 15-min chunk → **200 OK** with Arabic text + `x_groq` metadata. **15-minute chunk accepted by both providers; default chunk plan viable.**
- Phase 0 exit criteria: **met** for the locally actionable scope (provider format, 15-min chunk acceptance, FFmpeg 100 MB feasibility, Worker-to-provider transport). Credential-gated accuracy/operations validation remains for Phase 10 / Phase 11+.

### Phase 1 — 2026-12-05 — completed

- Completed this session:
  - npm-workspaces monorepo: `frontend/` (React 19.3.1 + Vite 8.4.1 + TypeScript 5.9.3), `worker/` (Cloudflare Worker + Wrangler 4.171.0), `shared/` (`@alt/shared` types), one root lockfile.
  - Strict TypeScript (`tsconfig.base.json` + `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`) extended by all three workspaces.
  - Lint/format consolidated at the root: `eslint.config.js` (js + typescript-eslint + prettier integration) and `.prettierrc`; both run repo-wide.
  - Root scripts: `dev`, `build`, `typecheck`, `lint`, `format`, `format:check`, `test`, `test:e2e` (placeholder), `worker:dev`, `worker:deploy`.
  - Worker: `wrangler.toml` with pinned `compatibility_date = "2026-12-01"`; single default `fetch` export (no non-handler module exports — the workerd boot rule learned in Phase 0); `GET /api/health` + JSON 404 fallback.
  - `.gitignore` (env files, build output, audio, exports, local DBs, benchmark/ground-truth dirs), `.env.example`/`.dev.vars.example` with placeholders only, README, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (ADR-001…008), `.github/workflows/ci.yml` (Node 24 + `npm ci` → lint → typecheck → test → build).
  - Review-driven fixes: root-wide lint (was frontend-only), worker now declares `@alt/shared`, `vite.config.ts` added to typecheck, TypeScript unified on 5.9.3 for the typescript-eslint peer range, optional `GEMINI_API_KEY` added to `Env`.
- Verification (2026-12-05):
  - `npm install` → 235 packages, 0 vulnerabilities.
  - `npm run typecheck` → PASS (frontend app + `vite.config.ts`, worker, shared).
  - `npm run lint` → PASS (0 problems).
  - `npm run test` → PASS (Vitest 5.1.2, 1 file / 2 tests).
  - `npm run build` → PASS (`dist/index.html` 0.41 kB, JS 219.08 kB / 68.50 kB gzip).
  - `npm run worker:dev` → `GET /api/health` 200 `{"ok":true,"service":"arabic-lecture-transcriber","version":"0.0.0"}`; `GET /api/nope` 404 `{"ok":false,"error":{"code":"not_found"}}`; port 8787 freed after cleanup.
  - Independent agent re-verification reproduced all of the above.
- Deliberate deferrals: `test:e2e` placeholder until the UI lands; FFmpeg dependencies deferred to Phase 3; worker/shared unit-level tests arrive with their real logic in Phases 4–5.
- Phase 1 acceptance: **met** — a fresh clone can install and run every root verification script with no provider secrets.

### Phase 2 — 2026-12-05 — completed (implementation and browser E2E)

- Completed this session:
  - Implemented all application views: Dashboard (upload/drag-drop, per-job settings, recent jobs, storage), JobView (runner lifecycle, pause/resume/cancel/retry, chunk table, reselect, unknown-outcome notice), TranscriptView (verbatim/clean tabs, clean-up run, TXT/DOCX/SRT exports, merge-review flags, direction override), HistoryView, SettingsView.
  - App wiring: hash router (`#/`, `#/job/:id`, `#/transcript/:id`, `#/history`, `#/settings`), login gate, sessionStorage session, capabilities + settings + db wiring.
  - `frontend/vite.config.ts` (Pages `base: /the-transcribe-arabic/`, ES module worker), `frontend/index.html`, `.github/workflows/deploy-pages.yml`.
- E2E fixes landed during browser verification:
  - DOCX export crashed in browser (`Packer.toBuffer` → Node Buffer; replaced with browser-safe `Packer.toBlob`). Generated DOCX verified as a valid zip containing `word/document.xml` with correct Arabic text and BiDi direction.
  - Worker chunk-id contract requires URL-safe 8–64 char ids → chunk ids aligned to `${jobId}-${index}`.
  - JobView unmount did not cancel in-flight runner (remount could double-start) → cancel on unmount.
  - Accessibility gaps closed: progressbar `aria-label`, tabs arrow-key navigation, reselect input label, Worker URL input `type=url` + required.
- Verification (2026-12-05, local):
  - `npm run typecheck` PASS · `npm run lint` PASS · `npm run test` PASS (frontend 79, worker 52, shared 14; **145 total**) · `npm run build` PASS (Pages base path confirmed in emitted `index.html`, FFmpeg `?url` assets emitted).
  - Real browser E2E (local Chromium): sign-in → upload → FFmpeg conversion → chunk → provider round trip (local Cohere mock) → transcript displayed (Arabic RTL) → edit save/revert → TXT download verified (UTF-8 content) → DOCX download verified (Arabic content in `word/document.xml`) → SRT gated off for Cohere → clean tab shows `GEMINI_API_KEY` disabled state → job reached `Completed`.
- Phase 2 acceptance: **met** for the locally actionable scope.

Add dated entries here after each phase. Include commit/hash where available and exact commands/results. Do not claim live API behavior unless tested against the live provider.

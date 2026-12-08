# Decision log

Material decisions and deviations from `AGENTS.md` / `TASKS.md`. Each entry:
date, decision, reason, evidence, and status.

---

## ADR-001 — npm workspaces as the monorepo tool

- **Date:** 2026-12-04
- **Status:** accepted (foundation lands in Phase 1)
- **Decision:** Use npm workspaces (`frontend`, `worker`, `shared`) with a single
  root lockfile. Node 24.18.0 / npm 11.16.0 are installed on the development
  machine.
- **Why:** No package manager was pre-existing. npm ships with Node, needs no
  extra tooling, and keeps the lockfile policy simple. AGENTS.md prefers npm
  workspaces unless there is a strong reason otherwise.
- **Evidence:** `node --version` → v24.18.0; `npm --version` → 11.16.0.
- **Deviation:** none.

---

## ADR-002 — Repository started empty apart from instructions

- **Date:** 2026-12-04
- **Status:** accepted
- **Decision:** Initialize git on branch `main` and build from scratch. Nothing
  was deleted or overwritten.
- **Why:** The working directory contained only `AGENTS.md` and `TASKS.md`; it was
  not a git repository.
- **Evidence:** `Get-ChildItem -Force` listed only the two Markdown files;
  `git status` reported no repository before `git init`.
- **Deviation:** none.

---

## ADR-003 — Phase 0 evidence is split by what can be proven locally

- **Date:** 2026-12-04
- **Status:** accepted
- **Decision:** Phase 0 is split into locally provable work (docs, audio
  conversion benchmark, browser FFmpeg spike, local Worker multipart/byte-cap
  spike) and credential-gated work (live Cohere/Groq requests, real 15-minute
  duration test, ASR accuracy comparison). Credential-gated work stays unchecked
  in `TASKS.md` until the user supplies credentials and approves live calls.
- **Why:** The user explicitly forbade consuming live API credits without
  approval, and AGENTS.md forbids claiming untested behavior.
- **Evidence:** See `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.
- **Deviation:** none; this is the documented fallback path in the task plan.

---

## ADR-004 — Do not rely on provider quota figures as guarantees

- **Date:** 2026-12-04
- **Status:** accepted
- **Decision:** Record verified quota figures with source URL and date, label them
  "as published on <date>", and show "unknown" in the UI when no reliable quota
  endpoint exists.
- **Why:** AGENTS.md forbids presenting free tiers as permanent.
- **Evidence:** Cohere trial: 1,000 calls/month, 5 audio requests/min
  (docs.cohere.com/v2/docs/rate-limits, 2026-12-04). Groq free tier
  `whisper-large-v3`: 20 RPM, 2,000 RPD, 7,200 audio-seconds/hour,
  28,800 audio-seconds/day (console.groq.com/docs/rate-limits, 2026-12-04).
- **Deviation:** none.

---

## ADR-005 — Gemini clean-up is off by default because free-tier data is used for training

- **Date:** 2026-12-04
- **Status:** accepted
- **Decision:** The clean-up feature defaults to off and shows an explicit
  warning. If it is enabled with a free-tier Gemini key, the lecture text is used
  by Google to improve its products, and human reviewers may read it. Paid-tier
  keys are not used for product improvement.
- **Why:** Privacy requirement in AGENTS.md §11; the lecture is private study
  material.
- **Evidence:** https://ai.google.dev/pricing (free-tier rows marked "Free of
  charge" and "Used to improve our products: Yes") and https://ai.google.dev/terms
  ("Unpaid Services" → "How Google Uses Your Data"), 2026-12-04. Details and
  quotes: `docs/evidence/gemini-cleanup-verification.md`.
- **Deviation:** strengthens the original plan (which only said "optional").

---

## ADR-006 — Phase 0 spikes live under `spikes/`, not in the production packages

- **Date:** 2026-12-04
- **Status:** accepted
- **Decision:** Keep proof-of-concept code in `spikes/` with its own
  `package.json` files. Production workspace layout is created in Phase 1.
- **Why:** The user asked for Phase 0 only; production scaffolding belongs to
  Phase 1. Spikes must still be runnable and testable.
- **Deviation:** minor sequencing only; no architectural change.

---

## ADR-007 — Default upload profile: 16 kHz mono MP3 48 kbps; FLAC needs a size guard

- **Date:** 2026-12-04
- **Status:** accepted for size/format; **accuracy impact unresolved**
- **Decision:** Convert to 16 kHz mono MP3 at 48 kbps by default, with 64 kbps MP3
  and FLAC kept as selectable benchmark profiles. Apply a per-chunk byte check to
  every profile and **fail** above `24_000_000` bytes before upload. There is no
  automatic re-split; see ADR-009.
- **Why:** MP3 is constant-bitrate, so its size per minute is content-independent:
  a 15-minute 48 kbps chunk is ~5.40 MB and 64 kbps is ~7.20 MB, both far below
  the 24 MB guard and the provider 25 MB cap. FLAC is variable: 15 minutes of
  16 kHz mono pink noise came out at 21.29 MB, which is inside the cap but with
  little margin, and real speech with music or room tone could exceed it.
- **Evidence:** `node spikes/audio-benchmark/bench.mjs` and
  `node spikes/audio-benchmark/realistic-profile.mjs`; results in
  `docs/evidence/audio-benchmark.md` and
  `docs/evidence/realistic-profile-sizes.md`.
- **Explicitly not claimed:** 48 kbps has no accuracy impact. That requires the
  Phase 10 Arabic WER comparison against 64 kbps and FLAC.
- **Deviation:** none; the plan already required benchmarking before claiming.

---

## ADR-008 — Chunk extraction uses `-ss` before `-i`; proxy ships stream mode by default

- **Date:** 2026-12-04
- **Status:** accepted (proxy default pending live provider test)
- **Decision 1 (audio):** Extract chunks with
  `ffmpeg -ss <start> -i <input> -t <duration> ...` (input seeking).
- **Decision 2 (proxy):** The Worker sends a streaming multipart envelope as a
  generic `ReadableStream` (chunked) by default. If an upstream answers
  `411 Length Required`, it retries once with a buffered `Uint8Array` body and a
  real `Content-Length`. It does not use `FixedLengthStream`.
- **Why (audio):** Input seeking produced 1.03 s vs 1.80 s for output seeking on
  the same chunk, with the beep onset measured at 9.234 s in both cases (0.0 ms
  error, one 10 ms analysis window). It is faster and sample-accurate on the
  tested fixture.
- **Why (proxy):** Cloudflare documents that any non-`FixedLengthStream`
  `ReadableStream` body is sent with chunked encoding, and the Free plan allows
  only 10 ms of CPU per request, so avoiding buffering is mandatory. A wrong
  `Content-Length` is worse than no length; the 411 fallback therefore computes
  the exact multipart length from the bytes it buffered and never trusts a
  client-declared length.
- **Evidence:** `node spikes/audio-benchmark/bench.mjs --chunks-only` (seek table);
  `docs/evidence/worker-proxy-spike.md` (transport behaviour under
  `wrangler dev`); `docs/evidence/cloudflare-platform-verification.md` (platform
  guarantees).
- **Unresolved:** whether Cohere/Groq accept a chunked multipart upload. This
  needs credentials and user approval. If both accept it, stream mode is final.
- **Deviation:** none.

---

## ADR-009 — Docs reconciled with the shipped implementation (2026-12-06)

- **Date:** 2026-12-06
- **Status:** accepted; corrects the forward-looking wording in ADR-007 and
  ADR-008 where it no longer matches the code.
- **Decision — document current behavior, not the plan:**
  - **Persistence is best-effort.** `AppDatabase.open` calls
    `requestPersistentStorage()` without awaiting it; that helper calls
    `navigator.storage.persist()` and returns `false` when the API is missing,
    denied, or throws. Data is not guaranteed to survive eviction; Settings
    shows `navigator.storage.estimate()` when the browser exposes it.
  - **Oversized chunks are hard-rejected.** A converted chunk above
    `MAX_AUDIO_BYTES` (24,000,000) throws `ChunkTooLargeError`; the runner marks
    the chunk failed and non-retryable. There is no automatic re-split; settings
    are snapshotted per job, so a new job with different settings is required.
  - **The fixed-length fallback is 411-only.** The Worker streams a chunked
    multipart body by default. On an upstream `411 Length Required` it buffers
    the remaining capped audio into a `Uint8Array`, assembles the multipart body,
    and sends a real `Content-Length`. It does not use `FixedLengthStream`.
    Beyond that 411 fallback, the Worker does not re-send; the client queue
    retries only transient codes and treats a post-upload timeout (504) as an
    unknown outcome.
  - **Multi-track requires an explicit choice.** `ChunkExtractor` maps the chosen
    audio stream with `-map 0:a:N`; `probeAudioTracks` enumerates audio streams;
    `createJob` accepts optional `{ ffmpeg?, trackIndex?, audioTracks? }`, probes
    with FFmpeg when `audioTracks` is not supplied, and rejects a multi-track
    source whose `trackIndex` is null with `JobValidationError`. The Dashboard
    detects audio streams for any supported source and makes the user pick the
    lecture track when several exist. No silent first-track fallback and no
    strongest-channel claim; `-ac 1` still downmixes the chosen track's channels
    and no per-channel selection is performed.
  - **Exports:** TXT, DOCX, PDF print-to-PDF, and SRT (only when every chunk
    has segments) are implemented. See **ADR-011** for the PDF font/rendering
    decision.
  - **`npm run test:e2e` is a placeholder** that prints a message; no browser
    suite (Playwright or otherwise) is configured.
  - **No production deployment has been performed.** Deployment instructions
    live in `docs/DEPLOYMENT.md`; Phase 11 remains open in `TASKS.md`.
- **Why:** `AGENTS.md` forbids claiming untested or unimplemented behavior. This
  entry keeps the architecture, troubleshooting, and validation docs aligned with
  what the code actually does.
- **Evidence:** `frontend/src/lib/db/database.ts`,
  `frontend/src/lib/audio/converter.ts`,
  `frontend/src/lib/jobs/controller.ts`, `frontend/src/lib/jobs/runner.ts`,
  `frontend/src/lib/api/client.ts`, `worker/src/transcribe.ts`,
  `worker/src/multipart.ts`, `worker/src/providers.ts`, `package.json`,
  `TASKS.md`.
- **Deviation:** none; this is a documentation correction.

## ADR-010 - IndexedDB upgrades use an append-only, additive migration chain

- **Date:** 2026-12-06
- **Status:** accepted.
- **Decision:** `frontend/src/lib/db/database.ts` owns the whole schema history.
  - `MIGRATIONS` is an ordered, append-only list of `{ version, description, apply }`
    entries. `DB_VERSION` is derived from its last entry, so the constant cannot
    drift away from the chain.
  - `openDatabase` validates the chain (positive, strictly increasing versions),
    refuses to open a version other than the newest migration, and runs only
    entries newer than `oldVersion` inside the `onupgradeneeded` versionchange
    transaction.
  - Migrations are additive: they may create stores/indexes or backfill fields,
    but must never delete a store, index, or record and must never call `clear()`.
    `ensureStore` is idempotent, so shared helpers can run against an existing
    schema without replacing it.
  - Downgrades are refused with `SchemaDowngradeError`. The app never calls
    `indexedDB.deleteDatabase()` or recreates stores to "fix" a version mismatch;
    the user reloads the newer build and the stored data stays untouched.
  - A migration that throws aborts the versionchange transaction. IndexedDB rolls
    the upgrade back, and the previous schema and data remain readable; the app
    surfaces `MigrationError`. A concurrent tab that blocks the upgrade produces
    `DatabaseBlockedError` and asks the user to close it; if the block later
    clears, the rejected upgrade is aborted so no schema change is applied in
    the background.
- **Why:** the app is local-first and the IndexedDB database is the only copy of
  transcripts, edits, chunk results, usage, and optional source audio. Silent
  destructive upgrades or downgrades would lose unrecoverable user work. An
  explicit chain keeps every future schema change reviewable and testable.
- **Evidence:** `frontend/src/lib/db/database.ts` (policy header, `MIGRATIONS`,
  `openDatabase`, error classes), `frontend/src/lib/db/database.test.ts`
  (`IndexedDB schema migrations`, 8 tests). Verification:
  `npx vitest run src/lib/db/database.test.ts` -> 24 passed.
- **Deviation:** none. `DB_VERSION` stays 1 because this task added the policy and
  tests, not a new schema feature.

## ADR-011 - PDF export uses browser print-to-PDF + bundled Amiri

- **Date:** 2026-12-07
- **Status:** accepted; automated Chromium verification complete; cross-viewer
  manual verification pending.
- **Decision:**
  - Reuse the existing **Verbatim / Clean** selection, `Direction`, `detectDirection`,
    `printPdf`, escaped print HTML, safe print titles, and `exportFileName`; do not
    summarize, reorder, trim, invent, or mutate transcript text. Blank lines and
    mixed-direction content are preserved. Line-ending conversion to LF is rendering
    only. Verbatim remains immutable and Clean remains separate.
  - Add an **Export PDF** action that opens a clean print view. The user chooses
    **Save as PDF** in the browser print dialog; it is not a directly generated PDF
    `Blob`, so no new PDF rendering/shaping dependency is introduced.
  - Print UTF-8 A4 output with per-paragraph `dir="rtl"` / `dir="ltr"` based on
    first-strong-character `detectDirection`, root `dir="auto"`, explicit app
    `auto` / `rtl` / `ltr`, `unicode-bidi: plaintext`, Arabic + Latin support,
    `overflow-wrap`, readable line height, print margins, `orphans`, `widows`, and
    page-break protection.
  - Bundle **unmodified Amiri Regular**, not runtime CDN or arbitrary external
    fonts. Source: Google Fonts mirror `ofl/amiri/Amiri-Regular.ttf`, originally
    distributed by The Amiri Project. Font **Version 1.002**. **Copyright 2010-2022
    The Amiri Project Authors** (<https://github.com/aliftype/amiri>).
  - Font license: **SIL Open Font License 1.1**; full `OFL.txt`, attribution, and
    source in `frontend/public/fonts/amiri/`. No reserved-name modified version;
    no secrets or transcript data in assets. The print view uses only a same-origin
    URL derived from Vite `BASE_URL`, including `/the-transcribe-arabic/`.
  - Load `ArabicLecture` (Amiri Regular) + serif fallback; verify
    `document.fonts.load`; print **only after local Arabic + Latin font readiness**;
    fail safely if font loading fails. Fallback rendering is not accepted as proof
    of verified Amiri output.
  - Hidden print frame is removed on `afterprint`; creation/font/print failures
    remove it; no transcript print view remains holding content after printing.
- **Evidence:**
  - `frontend/src/lib/export/pdf.ts`, `pdf.test.ts`; `TranscriptView` `exportPdf`.
  - `e2e/pdf-rendering.spec.ts`: synthetic Arabic/MSA-style + English
    code-switching + numerals + punctuation + diacritics + `ة/ه` + `أإآ` +
    `[غير واضح]`; source order; blank lines; RTL/LTR; `@font-face`; `@page`;
    `ToUnicode`; `FontFile2`.
  - Real Chromium `page.pdf` generated one-page synthetic output. **Embedded
    `AAAAAA+Amiri-Regular`, TTF, ~56 KB subset**; raw `FontFile2` + `ToUnicode`;
    `Amiri` name; rendered non-blank pixels; print DOM content/order. Generated
    output inspection uses PyMuPDF for extraction/font/render checks. PDF text
    extraction can reorder Arabic glyphs visually; original print DOM order is
    unchanged.
  - `e2e/transcribe-export.spec.ts` app Export PDF + `afterprint` cleanup E2E.
- **Open verification:** inspect actual rendered output in Chrome/Edge, Firefox,
  Safari where available + PDF viewer; verify visual Arabic shaping (no
  disconnected letters), BiDi numeric/punctuation placement, embedded fonts,
  verbatim/clean, mixed Arabic-English, RTL/LTR, page breaks. Image/PDF input is
  unavailable in this environment; no claim of manual or Safari/Firefox verification.
- **Considered alternatives:** direct generated PDF `Blob` via a PDF/shaping
  library; not needed for print-to-PDF and would require current docs + separate
  library/font/shaping verification. Fallback system Arabic fonts rejected because
  embedded verified Amiri is available under OFL.

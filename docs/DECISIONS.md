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
  every profile and re-split or fail above `24_000_000` bytes before upload.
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
- **Decision 2 (proxy):** The Worker builds a streaming multipart envelope and
  sends it as a generic `ReadableStream` (chunked) by default. A
  `FixedLengthStream` variant exists and is used per provider only if the live
  test shows the provider rejects a chunked upload.
- **Why (audio):** Input seeking produced 1.03 s vs 1.80 s for output seeking on
  the same chunk, with the beep onset measured at 9.234 s in both cases (0.0 ms
  error, one 10 ms analysis window). It is faster and sample-accurate on the
  tested fixture.
- **Why (proxy):** Cloudflare documents that any non-`FixedLengthStream`
  `ReadableStream` body is sent with chunked encoding, and the Free plan allows
  only 10 ms of CPU per request, so avoiding buffering is mandatory. A wrong
  `Content-Length` is worse than no length; fixed mode therefore computes the
  exact multipart length from the declared audio size and refuses to run without
  one.
- **Evidence:** `node spikes/audio-benchmark/bench.mjs --chunks-only` (seek table);
  `docs/evidence/worker-proxy-spike.md` (transport behaviour under
  `wrangler dev`); `docs/evidence/cloudflare-platform-verification.md` (platform
  guarantees).
- **Unresolved:** whether Cohere/Groq accept a chunked multipart upload. This
  needs credentials and user approval. If both accept it, stream mode is final.
- **Deviation:** none.

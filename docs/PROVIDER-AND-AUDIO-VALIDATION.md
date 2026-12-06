# Provider and Audio Validation

Living document for provider and audio validation. It started as the Phase 0
record; it now also states what the implemented client/Worker actually do, so a
claim here never drifts from the code. Every number below was measured on this
machine with synthetic fixtures unless it is explicitly marked as a provider
claim.

- Last updated: 2026-12-06
- Machine: Windows, Node 24.18.0, npm 11.16.0, 14.9 GiB RAM
- Harnesses: `spikes/audio-benchmark/`, `spikes/ffmpeg-browser/`, `spikes/worker-proxy/`
- Evidence: `docs/evidence/` (JSON + markdown), `docs/DECISIONS.md` (ADRs)

Status legend: **Proven** = measured here with a reproducible command.
**Documented** = quoted from official docs on the access date, not exercised.
**Unproven** = requires credentials, real lecture audio, or a deployed Worker.

---

## 1. Provider contracts (documented)

| Item | Cohere | Groq |
|---|---|---|
| Endpoint | `POST https://api.cohere.com/v2/audio/transcriptions` | `POST https://api.groq.com/openai/v1/audio/transcriptions` |
| Model (fixed server-side) | `cohere-transcribe-arabic-07-2026` | `whisper-large-v3` |
| Required multipart fields | `file`, `model`, `language` | `file`, `model` |
| Language for Arabic-dominant audio | `ar` | `ar` |
| Accepted formats | flac, mp3, mpeg, mpga, ogg, wav | flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm |
| Documented file cap | 25 MB | 25 MB (free tier), 100 MB (dev tier) |
| Max audio duration | **not documented**; 15 min accepted live on a synthetic chunk | 25 MB cap is the practical limit |
| Timestamps | none | `verbose_json` with `segment` / `word` |
| Prompt hint | not part of the Arabic model request | up to 224 tokens |
| Response shape (json) | `{ "text": "..." }` | `{ "text": "..." }` |

Sources (accessed 2026-12-04):
- https://docs.cohere.com/v2/docs/transcribe-arabic
- https://docs.cohere.com/v2/docs/audio-transcription-quickstart
- https://console.groq.com/docs/speech-to-text

Quota figures observed on the same date are recorded in `docs/DECISIONS.md`
(ADR-004) with the caveat that free allowances can change without notice. The UI
must show "unknown" whenever a provider exposes no quota endpoint.

### 1.1 Still unproven
- Whether the **Worker's chunked** multipart request (no outgoing `Content-Length`)
  is accepted by Cohere/Groq. The live smoke used Node `FormData` (known length);
  only the field-order contract and the 15-minute duration were exercised.
- Whether Groq bills/behaves as expected at the chosen chunk length (10 s minimum
  billed duration matters for the final short chunk).
- Any real Arabic accuracy comparison (48 / 64 kbps / FLAC, Cohere vs Groq).

**Decision:** keep 15 minutes / 8 s overlap as the configurable default. The live
duration test on a synthetic 15-minute chunk passed on 2026-12-04 for both
providers (`docs/evidence/live-provider-smoke-2026-12-04.md`), but that is not a
real-lecture accuracy validation; re-check on real audio in Phase 10. The client
must still be able to shrink the chunk length without code changes.

---

## 2. Source-file sizes and conversion profile (proven, synthetic)

Fixture: `.local-fixtures/lecture-120min.mp3`, 100.80 MB, 7200 s, 44.1 kHz stereo,
mostly digital silence with three 1 kHz beeps at 61.234 s, 901.234 s and 7199.0 s.

Command: `node spikes/audio-benchmark/bench.mjs`

| Profile | Whole 120 min | Time | Realtime factor | Bytes/min |
|---|---:|---:|---:|---:|
| 16 kHz mono MP3 48 kbps | 43.2 MB | 7.4 s | ~969x | 360,000 |
| 16 kHz mono MP3 64 kbps | 57.6 MB | 8.0 s | ~897x | 480,000 |
| 16 kHz mono FLAC | 4.64 MB | 6.3 s | ~1142x | 38,700 |

The FLAC number is **not** trustworthy: the fixture is mostly silence, which FLAC
compresses to almost nothing. See section 2.1 for the realistic-content probe.

### 2.1 Realistic-content probe

Command: `node spikes/audio-benchmark/realistic-profile.mjs`

Synthetic 10-minute sources: `flite` speech (English) and pink noise (worst case
for lossless compression). This is a *compression* probe, not an ASR test.

| Content | Profile | Bytes/min | Projected 15-min chunk | Under 24 MB |
|---|---|---:|---:|:--:|
| flite speech | MP3 48 kbps | 360,076 | 5.40 MB | yes |
| flite speech | MP3 64 kbps | 480,100 | 7.20 MB | yes |
| flite speech | FLAC | 797,732 | 11.97 MB | yes |
| pink noise | MP3 48 kbps | 360,076 | 5.40 MB | yes |
| pink noise | MP3 64 kbps | 480,100 | 7.20 MB | yes |
| pink noise | FLAC | 1,419,080 | 21.29 MB | yes |

Consequences:

- MP3 is constant-bitrate, so its size per minute is content-independent. A
  15-minute 48 kbps chunk is ~5.4 MB; 64 kbps is ~7.2 MB. Both leave a wide
  margin under the 24,000,000-byte guard and the provider 25 MB cap.
- FLAC at 16 kHz mono stays under 24 MB for 15 minutes even on noise (21.3 MB),
  but the margin is thin and real speech with music or room tone could exceed it.
  FLAC therefore needs a per-chunk size check. The current client **hard-rejects**
  an oversized converted chunk (`ChunkTooLargeError`, non-retryable) and does
  **not** re-split automatically. Settings are snapshotted per job, so the user
  must start a new job with a lower chunk length or a smaller profile.
- **Default profile: 16 kHz mono MP3 48 kbps.** It is the smallest, it is
  accepted by both providers, and it leaves headroom for a longer chunk if the
  live duration test allows one. 64 kbps and FLAC remain benchmark options.
- Accuracy impact of 48 kbps on Arabic is **unproven** and must not be claimed.

### 2.2 Overlap and seek accuracy (proven)

Chunk plan: 900 s chunks with 8 s overlap (`spikes/audio-benchmark/chunk-plan.mjs`,
6 unit tests). For the 7200 s fixture this yields 9 chunks: eight 900 s chunks and a
final 64 s chunk. All 900 s chunks were 5,401,xxx bytes; the last was 385 KB.

Command: `node spikes/audio-benchmark/bench.mjs --chunks-only`

| Chunk | Start | Duration | Beep inside chunk | Measured | Error |
|---|---:|---:|---:|---:|---:|
| 0 | 0 s | 900 s | 61.234 s | 61.234 s | +0.1 ms |
| 1 | 892 s | 900 s | 9.234 s | 9.234 s | −0.1 ms |
| 8 | 7136 s | 64 s | 63.0 s | 63.0 s | +0.1 ms |

`-ss` placement (chunk 1, 892–1792 s, same output bytes):

| Strategy | Time | Beep onset | Error |
|---|---:|---:|---:|
| `-ss` **before** `-i` (input seeking) | 1.03 s | 9.234 s | 0.0 ms |
| `-ss` **after** `-i` (output seeking) | 1.80 s | 9.234 s | 0.0 ms |

**Decision:** use `-ss <start> -i <input> -t <duration>` (input seeking). It is
~40% faster, sample-accurate on this fixture, and the measured onset error is
within one 10 ms analysis window. This satisfies the AGENTS.md requirement to
document seek placement. Accuracy on VBR MP3 and M4A still needs confirmation
with real files (input seeking can land on a frame boundary; the 8 s overlap
absorbs residual error, but this is an assumption to verify in Phase 12).

---

## 3. Browser FFmpeg.wasm feasibility

Harness: `spikes/ffmpeg-browser/` (Vite, `base: '/alt-spike/'`, single-thread
`@ffmpeg/core` 0.12.10, no SharedArrayBuffer, no COOP/COEP).

Design constraints deliberately baked in, because GitHub Pages cannot set
`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy`:

- single-thread core only, so `crossOriginIsolated === false` is expected and fine;
- core assets copied into `public/ffmpeg-core/` and referenced through
  `import.meta.env.BASE_URL` so they resolve under a repository subpath;
- one FFmpeg instance, chunks extracted one at a time, each output deleted from
  MEMFS after it is read;
- the original file stays in MEMFS (and the original `File` object stays alive)
  until the last chunk is extracted.

Results: measured on 2026-12-04 in Microsoft Edge 158 (Chromium) on a 4-core,
16 GB Windows machine. Full detail: `docs/evidence/ffmpeg-browser-spike.md`.

| Question | Result |
|---|---|
| Core loads under `/alt-spike/`? | yes, 305 ms warm / 1,290 ms cold, no asset requested outside the subpath |
| `crossOriginIsolated` | `false`, i.e. no `SharedArrayBuffer` needed |
| 6 input formats → 16 kHz mono MP3 | all 6 succeed (mp3, m4a, wav, flac, ogg, mp4) |
| 100.8 MB / 120 min source | fetched in 430 ms, written to MEMFS in 58 ms, processed end to end |
| per-chunk cost (900 s chunk) | 14 s for chunk 0, 44 s for chunk starting at 892 s |
| full 2-hour conversion | 76.6 s, output 43,200,693 B (matches native 43.2 MB) |
| chunk size | 5,400,693 B = 22% of the 24 MB guard |
| beep onset accuracy in browser | −0.1 ms vs native |
| original source reusable after all work | yes, re-extracted chunk 0 is byte-identical |
| whole large suite wall time | 215 s |
| peak JS heap | 109 MB (the source `ArrayBuffer`); WASM heap is **not** included |

**Blocking build finding:** the UMD core cannot load in a Vite build. `@ffmpeg/ffmpeg`
creates a module worker, `importScripts()` throws there, and the fallback
`await import(coreURL)` needs the ESM build's default export. The first build
failed with `Error: failed to import ffmpeg-core.js`; switching `copy-core.mjs` to
`@ffmpeg/core/dist/esm` fixed it. Phase 1 must ship the ESM core.

**Memory is not proven.** `performance.memory` peaked at 109 MB, but the WASM
linear memory (32 MB core + 100.8 MB source + chunk + optional 43.2 MB output in
MEMFS) is invisible to it. No ceiling is claimed. Phase 3 should feed FFmpeg from
`File.stream()` slices instead of one 100 MB `ArrayBuffer`, and measure with
`performance.measureUserAgentSpecificMemory()` where available.

Known limitations recorded there: one browser and one machine; synthetic audio;
Firefox/Safari untested; multi-track selection has no UI (the extractor supports
`-map 0:a:N`, but the app always passes no track index, so FFmpeg uses the
default audio stream); per-chunk seek cost grows with chunk index, so a single
decode-and-split pass may beat extract-per-chunk and should be benchmarked in
Phase 3.

---

## 4. Worker → provider streaming strategy

Harness: `spikes/worker-proxy/` (Worker spike, `mock-upstream.mjs`, vitest unit
tests, `integration.mjs` end-to-end against `wrangler dev`).

Implementation choices under test:

1. Raw audio body in, no `request.formData()` / `request.arrayBuffer()`.
2. Exact MIME allowlist; `Content-Length` validated when present but never trusted.
3. A `TransformStream` counts actual bytes and errors the stream above
   `24_000_000`, so an understated or missing `Content-Length` cannot smuggle a
   larger body through.
4. Multipart envelope built as head + audio stream + tail, with a random
   boundary and CRLF framing identical to RFC 7578.
5. Two outgoing modes, but only one is automatic:
   - **stream** — generic `ReadableStream`, so the runtime sends
     `Transfer-Encoding: chunked` (default);
   - **fixed (411 fallback only)** — after an upstream answers `411 Length
     Required`, the Worker reads the remaining capped audio into a `Uint8Array`
     once, assembles the whole multipart body, and sends it with a real
     `Content-Length`. It does **not** use `FixedLengthStream`.
6. Fixed provider URLs/models/languages; only the dev spike honours an
   `UPSTREAM_BASE` override, and only when `ALLOW_DEV_UPSTREAM === "1"`.

Cloudflare platform facts that constrain this (verified 2026-12-04, see
`docs/evidence/cloudflare-platform-verification.md`): Free plan CPU 10 ms per
request, 128 MB memory, 100 MB request body, 50 subrequests, no hard wall-clock
limit while the client is connected; a generic `ReadableStream` body is sent
chunked while `FixedLengthStream` sets `Content-Length`. The current Worker uses
the chunked path by default and the buffered `Uint8Array` for the 411 fallback;
it does not use `FixedLengthStream`.

Results: end-to-end run completed via `node integration.mjs` on 2026-12-04 (Workerd 1.20261201.1, Wrangler 4.171.0, Vitest 5.1.2). The final run scored **10 passed, 0 failed** (see the results table below).

| # | Scenario | Result |
|---|---|---|
| 1 | health | PASS |
| 2 | cohere stream 5 MB | **PASS** — chunked, valid multipart, fields/bytes correct |
| 3 | cohere fixed 5 MB | **PASS** — fixed-length body value delivered, `Content-Length: 5000429` set, `chunked === false` |
| 4 | groq fixed, short body | PASS (non-200) |
| 5 | 24.5 MB body | PASS (413) |
| 6 | no auth | PASS (401) |
| 7 | bad origin | PASS (403) |
| 8 | wrong MIME | PASS (415) |
| 9 | path traversal job id | PASS (400) |
| 10 | filename traversal | PASS (sanitized) |

**Final result: 10 passed, 0 failed.** The Worker boot blocker (`export const MAX_AUDIO_BYTES` → runtime TypeError) was found and fixed by this run; without the fix nothing could boot. The fixed-length path was then made green by assembling a fixed-length multipart body value instead of piping through a `FixedLengthStream`.

Full detail, the multipart transport verification and limitations: `docs/evidence/worker-proxy-spike.md`.

Current interpretation: streaming mode (generic `ReadableStream`) is **verified working** end-to-end against a local mock provider (chunked, valid multipart, byte-exact), and the fixed-length mode now delivers a real `Content-Length`. This is the locally-proven transport half of ADR-008's plan; the provider-side acceptance of the chunked body still needs a live provider test.

### 4.1 Decision rule (pre-registered, to avoid post-hoc rationalisation)

- The **stream** path is the default and the shipped path. It keeps Worker CPU
  and memory minimal, which matters because the Free plan allows only 10 ms of
  CPU per request.
- If a provider answers `411 Length Required`, the Worker retries **once** with
  the **fixed** path: it buffers the remaining already-capped ≤24 MB body into a
  `Uint8Array` and sends a real `Content-Length`. It still never decodes or hashes
  the audio; the cost is one buffered copy and a second attempt.
- Buffering is therefore 411-only and bounded, not a general retry mechanism.
  The Worker does not re-send other failures; the client queue retries only
  transient codes (429, selected 5xx, pre-upload connection failures) with
  backoff, and treats a post-upload timeout as an unknown outcome.
- A length mismatch in fixed mode fails the request; it must never silently
  truncate or pad audio.

### 4.2 Still unproven
- Upstream (Cohere/Groq) acceptance of a chunked multipart body generated by a
  Worker. Needs a live request with credentials.
- Whether any intermediary buffers the chunked body (no documented restriction,
  but not measured).
- Real Free-plan CPU time for a 5–10 MB streamed upload, and behaviour at the
  10 ms limit.
- Worker memory under a 24 MB body in fixed mode vs stream mode.

---

## 5. Open validation checklist

| Question | Status | How it gets closed |
|---|---|---|
| Cohere 15-minute request accepted? | Proven live (synthetic chunk) | `docs/evidence/live-provider-smoke-2026-12-04.md` |
| Fallback chunk duration if not | Not needed for the tested 15-minute chunk | re-test on real lecture audio |
| 48 kbps vs 64 kbps vs FLAC Arabic accuracy | Unproven | Phase 10 WER benchmark |
| Cohere vs Groq accuracy (Egyptian, MSA, code-switch) | Unproven | Phase 10 |
| 100 MB / 120 min in browser | Proven (one browser) | `docs/evidence/ffmpeg-browser-spike.md` |
| FFmpeg core under a Pages subpath | Proven | same file, Finding 2 |
| WASM peak memory ceiling | Unproven | Phase 3 measurement |
| Chunked multipart accepted upstream | Unproven | live Worker upload with credentials |
| Provider accepts a 5.4 MB chunk | Proven live (synthetic) | same live smoke evidence |
| Worker CPU under 10 ms for a real upload | Unproven | deploy a test Worker |
| Gemini clean-up free-tier data terms | Documented | ADR-005: default off + warning |

Nothing in this file may be upgraded from **Unproven** to **Proven** without a
command or live test recorded in `docs/evidence/`.

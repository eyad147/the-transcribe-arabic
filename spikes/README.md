# Phase 0 spikes

Throwaway proof-of-concept code. Production layout is built in Phase 1
(`frontend/`, `worker/`, `shared/`); nothing here is meant to ship as-is.

All spikes use synthetic audio. Provider calls are mocked or absent. Nothing is
deployed by any command in this directory.

## `audio-benchmark/` — native FFmpeg size + seek benchmark

Uses the system `ffmpeg`/`ffprobe` binaries. No npm dependencies.

```powershell
cd spikes/audio-benchmark
npm run fixtures      # generate synthetic fixtures into ../../.local-fixtures
npm test              # 6 chunk-planner unit tests
npm run bench         # whole-file conversion + 15 min chunks + seek comparison
npm run bench:chunks  # chunking + seek only (skips the slow whole-file pass)
npm run realistic     # flite speech / pink noise -> projected 15 min sizes
```

Outputs: `docs/evidence/audio-benchmark.{json,md}`,
`docs/evidence/realistic-profile-sizes.{json,md}`.

The 120-minute fixture is ~100.8 MB and takes ~1 minute to generate.

## `ffmpeg-browser/` — single-thread FFmpeg.wasm in a real browser

```powershell
cd spikes/ffmpeg-browser
npm install
npm run build        # copies @ffmpeg/core into public/, tsc, vite build
npm run preview      # serves the build at http://127.0.0.1:4173/alt-spike/
```

Serve the fixtures at the same time, from the repo root:

```powershell
node spikes/fixtures-server.mjs --port 4174
```

Open `http://127.0.0.1:4173/alt-spike/` and press the three buttons, or call the
automation hook from the console:

```js
await window.spike.load();
await window.spike.runFunctional();   // mp3/m4a/wav/flac/ogg/mp4 -> mp3
await window.spike.runLarge();        // 100.8 MB / 120 min source
window.spike.summary;                 // timings, sizes, peak JS heap, beep error
```

The `base` is deliberately `/alt-spike/` so a GitHub Pages subpath bug shows up
here instead of in production. `crossOriginIsolated` must be `false`: the
single-thread core needs no `SharedArrayBuffer` and Pages cannot send COOP/COEP.

## `worker-proxy/` — Worker streaming multipart proxy

```powershell
cd spikes/worker-proxy
npm install
npm run typecheck
npm test                 # multipart envelope unit tests (vitest)
node mock-upstream.mjs   # local fake provider on 127.0.0.1:4175
npm run dev              # wrangler dev on 127.0.0.1:8787
node integration.mjs     # end-to-end: starts both, asserts transport facts
```

`wrangler.jsonc` sets `ALLOW_DEV_UPSTREAM=1` and points `UPSTREAM_BASE` at the
mock. That override must never exist in the production Worker config. The bearer
token is a fixed dev string; the real HMAC session flow is Phase 4.

Two outgoing modes are compared:

- `POST /api/transcribe/cohere` → generic `ReadableStream` (chunked);
- `POST /api/transcribe/cohere?mode=fixed` → `FixedLengthStream` with an exact
  `Content-Length`.

The mock records which one arrived and whether the boundary, closing delimiter,
field values and file bytes were correct.

Neither mode has been tested against the real Cohere or Groq API yet. That
requires credentials and explicit approval.

## Evidence

Everything measured is written to `docs/evidence/`, and the conclusions (plus
what is still unproven) live in `docs/PROVIDER-AND-AUDIO-VALIDATION.md`.

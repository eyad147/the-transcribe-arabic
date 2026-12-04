# Browser / FFmpeg.wasm Feasibility Spike — Evidence

**Date:** 2026-12-04
**Harness:** `spikes/ffmpeg-browser` (Vite 8.4.1, TypeScript 7.0.2, `@ffmpeg/ffmpeg` 0.12.15, `@ffmpeg/core` 0.12.10)
**Browser:** Microsoft Edge 158.0.0.0 (Chromium), Windows, `hardwareConcurrency` 4, `deviceMemory` 16 GB
**Verdict:** passes, with one required build change and one documented memory caveat.

## Environment

| Item | Value |
|---|---|
| Page origin | `http://localhost:4173/alt-spike/` (deliberate GitHub-Pages-style subpath) |
| Vite `base` | `/alt-spike/` |
| `crossOriginIsolated` | **false** — no `SharedArrayBuffer`, no COOP/COEP |
| FFmpeg core variant | **ESM**, single-thread (`dist/esm`, 111,804 B JS + 32,232,419 B wasm) |
| Fixture server | `node spikes/fixtures-server.mjs --port 4174`, CORS-enabled, read-only |
| Source fixture | `lecture-120min.mp3`, 100,800,774 B, 7200 s, 44.1 kHz stereo, synthetic |

Commands:

```powershell
node spikes/fixtures-server.mjs --port 4174          # repo root
cd spikes/ffmpeg-browser
npm run build
npm run preview                                      # 4173, serves /alt-spike/
```

Driven through the page's automation hook (`window.spike`), not by clicking, so the
numbers are reproducible:

```js
await window.spike.load();
await window.spike.runFunctional();
await window.spike.runLarge();
window.spike.summary;
```

## Finding 1 — the UMD core does not load in a Vite build (blocking bug)

The first build copied `@ffmpeg/core/dist/umd`. Loading it in the browser failed:

```
load-ffmpeg-core  ok=false  ms=54  error="Error: failed to import ffmpeg-core.js"
```

Root cause, confirmed in `node_modules/@ffmpeg/ffmpeg/dist/esm/worker.js` and
`classes.js`:

- `FFmpeg.load()` creates its worker with `new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`.
- The worker first tries `importScripts(coreURL)`, which throws in a module worker
  (Vite/Rollup bundle the worker as a module).
- It then falls back to `self.createFFmpegCore = (await import(coreURL)).default`.
  The UMD file defines a global and has **no default export**, so the fallback
  yields `undefined` and the library throws `ERROR_IMPORT_FAILURE`
  ("failed to import ffmpeg-core.js").

Fix: copy `@ffmpeg/core/dist/esm` instead. Its last line is
`export default createFFmpegCore;`. After that change the same page loads the core
in **305 ms warm / 1,290 ms cold** from `/alt-spike/ffmpeg-core/ffmpeg-core.js`.

This is a Phase 1 build requirement, not a spike artefact.

## Finding 2 — asset resolution under a repository subpath works

The built HTML references `/alt-spike/assets/index-<hash>.js`, and the runner builds
the core URLs from `import.meta.env.BASE_URL`:

```ts
const base = import.meta.env.BASE_URL;           // "/alt-spike/"
await this.ffmpeg.load({
  coreURL: `${base}ffmpeg-core/ffmpeg-core.js`,
  wasmURL: `${base}ffmpeg-core/ffmpeg-core.wasm`,
});
```

Both `GET /alt-spike/ffmpeg-core/ffmpeg-core.js` (200, `text/javascript`) and
`GET /alt-spike/ffmpeg-core/ffmpeg-core.wasm` (200, `application/wasm`,
`Content-Length: 32232419`) were served from the subpath and the core loaded. No
asset was requested from `/` or from a parent directory.

## Finding 3 — all six input formats convert

30-second synthetic fixtures, 10 seconds extracted from the 5 s mark, converted to
16 kHz mono MP3 48 kbps:

| Input | Convert ms | Output bytes |
|---|---:|---:|
| mp3 | 128 | 60,741 |
| m4a | 132 | 60,840 |
| wav | 161 | 60,741 |
| flac | 343 | 60,741 |
| ogg | 112 | 60,741 |
| mp4 | 182 | 60,844 |

`writeFile`, `-ss` before `-i`, `-t`, `-ac 1`, `-ar 16000`, `libmp3lame -b:a 48k`,
`readFile` and `deleteFile` all behave. MP4 was a single-audio-track file; multi-track
selection is not tested here.

## Finding 4 — the 100.8 MB / 120-minute source processes end to end

Single page session, results from `docs/evidence/ffmpeg-browser-spike.json`:

| Step | ms | Bytes | Peak JS heap |
|---|---:|---:|---:|
| fetch 100.8 MB fixture over HTTP | 430 | 100,800,774 | 9.0 MB |
| write source into MEMFS | 58 | — | **109.0 MB** |
| extract chunk 0 (0–900 s) | 14,366 | 5,400,693 | 8.7 MB |
| extract chunk 1 (892–1792 s) | 44,060 | 5,400,693 | 14.9 MB |
| decode chunk 1 to 16 kHz s16 PCM | 25,114 | 28,800,000 | 20.6 MB |
| extract chunk 8 (7136–7200 s, 64 s) | 24,224 | 384,741 | 19.3 MB |
| full 120-minute conversion | 76,606 | 43,200,693 | 43.6 MB |
| re-extract chunk 0 and compare hash | 25,253 | 5,400,693 | 56.4 MB |
| **whole large suite wall time** | **215,065** | — | 109.0 MB |

Notes:

- The 5,400,693-byte chunk matches the native FFmpeg result (5,401,xxx bytes; the
  small difference is the container header bitrate mode, not duration). Every chunk
  is 5.4 MB, i.e. 22% of the 24,000,000-byte guard.
- The full 2-hour output was 43,200,693 bytes, matching the native 43.2 MB
  measurement, so wasm output is not systematically different.
- **`source-still-available` passed**: chunk 0 re-extracted after all other work
  produced a byte-identical file (FNV-1a hash match). The source blob in MEMFS was
  not consumed or deleted by earlier operations.
- **Beep accuracy:** the beep at absolute 901.234 s was found at 9.2339375 s inside
  chunk 1, i.e. **−0.1 ms** error — identical to native FFmpeg and within one 10 ms
  analysis window. Seeking is not drifting in the browser.
- Per-chunk cost is **not uniform**: 14 s for the first chunk, 44 s for a chunk that
  starts at 892 s, 24 s for the 64 s tail chunk. A 9-chunk job is therefore roughly
  4–6 minutes of conversion on this 4-core machine, before any upload. Re-extraction
  also re-decodes from the start of the file for each seek, so job time grows with
  chunk index; a single decode-and-split pass may be faster and should be benchmarked
  in Phase 3.

## Finding 5 — memory: measured JS heap is not the whole story

`performance.memory.usedJSHeapSize` peaked at **109 MB**, almost entirely from
holding the 100.8 MB `ArrayBuffer` for `writeFile`. That number excludes:

- the WASM linear memory (core + MEMFS: source 100.8 MB + one 5.4 MB chunk +
  optional 43.2 MB full output + 28.8 MB PCM buffer),
- the structured-clone copy made when the `Uint8Array` is posted to the worker.

So the real peak is materially higher than 109 MB and was not observed directly.
The run completed without an out-of-memory error on a 16 GB machine, but **no
memory ceiling is proven**. Phase 3 must avoid holding the whole source in JS at
once if possible (stream from `File.stream()` into MEMFS in slices) and should
measure with `performance.measureUserAgentSpecificMemory()` where available.

## Limitations (what this does NOT prove)

- One browser (Edge/Chromium) on one machine. Firefox and Safari are untested;
  Safari in particular has stricter wasm memory behaviour.
- Synthetic audio with long silences. Real speech lands at similar MP3 sizes
  because MP3 is CBR, but decode and encode times on dense Arabic speech may differ.
- The 30 s format fixtures are tiny; a real multi-track MP4 and a real 100 MB M4A
  are untested. Multi-track audio selection is unimplemented.
- Peak memory is understated (see Finding 5). No memory ceiling claimed.
- No IndexedDB, no worker-level cancellation, no progress UI; those are Phase 3/5.
- The beep check verifies one seek point per chunk, not every chunk.

## Reproduce

```powershell
node spikes/fixtures-server.mjs --port 4174
cd spikes/ffmpeg-browser
npm install
npm run build
npm run preview
# open http://localhost:4173/alt-spike/ and press the three buttons,
# or run the window.spike calls shown above
```

`npm run prepare:core` must copy from `@ffmpeg/core/dist/esm`. If it copies
`dist/umd`, loading fails with `failed to import ffmpeg-core.js`.

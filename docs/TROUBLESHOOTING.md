# Troubleshooting

## CORS
- Error `No 'Access-Control-Allow-Origin' header is present` or preflight fails:
  - Worker `ALLOWED_ORIGINS` must include your **exact** frontend origin (scheme + host + port),
    e.g. `https://<user>.github.io` or `http://127.0.0.1:5173`. No trailing slash, no wildcards.
  - Origin must match exactly; `http://localhost:5173` vs `http://127.0.0.1:5173` differ.
  - The request must hit `/api/...` on the deployed Worker URL; confirm no extra path on `apiBaseUrl`.
  - **CORS is not authentication**; a CORS error can mask a 401 — sign in again.

## Expired session (`unauthorized`, 401)
- Signed token expired/malformed/tampered or `SESSION_SIGNING_SECRET` rotated → **Sign out** and
  sign in again. `expiresAt` is epoch **milliseconds**. Worker URL change in Settings signs out.

## 413 / too large
- `audio_too_large` / `text_too_large`: chunk > `24_000_000` bytes (or clean-up text > cap). Lower
  chunk seconds / use MP3-48 profile; never retry 413 unchanged. Worker validates declared
  Content-Length AND counted bytes; client also checks output size before upload.
- A converted chunk above `24_000_000` bytes is rejected **locally before upload**
  (`ChunkTooLargeError`, non-retryable). The app does **not** automatically re-split it. Settings are
  snapshotted per job, so retrying the same chunk reuses the same size/profile; start a new job with
  a lower chunk length or a smaller profile instead.

## 429 rate limited
- `provider_rate_limited` + `Retry-After`. The app retries transient 429 with capped backoff +
  jitter and respects `Retry-After`; sequential processing + pause; check provider dashboard;
  **quota unknown** — don't assume daily refill. Retry later or use the other provider.
- Login brute-force: see `docs/DEPLOYMENT.md` (Cloudflare WAF rate limiting).

## Provider errors (5xx / timeout / network)
- `provider_*` mapped to safe codes; raw secrets never returned.
- **411 Length Required:** the Worker automatically retries once with a buffered fixed-length
  multipart body (≤24 MB) and a real `Content-Length`. This is the Worker's only automatic re-send;
  it does not use `FixedLengthStream`.
- **Unknown outcome:** `provider_timeout`/`provider_network_error` **after upload** → chunk marked
  `unknown`. The provider **may** have processed it; retry could double-charge. The app does NOT
  auto-retry these; inspect your provider dashboard before "Retry failed chunks". Chunk results
  already saved are not re-sent; verbatim from completed chunks is preserved.
- `provider_auth_failed`: invalid/revoked provider key in Worker secrets; not retryable.
- `provider_not_configured`: required secret missing on Worker.

## FFmpeg load failure
- `FFmpeg failed to load` / `Could not download an FFmpeg asset`: FFmpeg core/worker assets must be
  served under the correct **base path** (Pages subpath) and as ESM (`@ffmpeg/core`, not `-mt`).
  Reload; check Network tab for `ffmpeg-core-*.js/.wasm` + `worker-*.js` 404s; no COOP/COEP /
  SharedArrayBuffer needed (single-thread). Try another Chromium browser. Original file is never
  modified; reload and re-run if conversion failed mid-job.

## IndexedDB quota / persistence
- `StorageQuotaError` / `quota`: job data (chunks, transcripts, optional recording copy, usage)
  exceeds browser quota. Free space; **disable "Keep a local copy"**; delete old jobs.
- `navigator.storage.persist()` is requested **best-effort** when the database opens
  (`AppDatabase.open`); the browser may deny it (private mode, heuristics), so it is **not** a
  guarantee against eviction. Settings shows the browser's usage/quota estimate when available.
- After reload, if source missing: reselect the **same** file; fingerprint verified; completed
  chunks are not retranscribed. Private/incognito may block IndexedDB.

## Multi-track video / audio track
- `FFmpeg could not find an audio stream`: the app currently passes no track index, so FFmpeg uses
  the container's default audio stream. **No track picker is wired in the UI yet** (the extractor
  has `-map 0:a:N` support, but nothing selects a track). If the default track is wrong or missing,
  extract/convert the desired track with an external FFmpeg first, then upload that audio file.

## Partial results
- Failed/unknown chunks: completed chunks preserved; **Export partial transcript** /
  `needs-review`; failed chunk retry without retranscribing completed.

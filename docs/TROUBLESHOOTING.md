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

## 429 rate limited
- `provider_rate_limited` + `Retry-After`. The app retries transient 429 with capped backoff +
  jitter and respects `Retry-After`; sequential processing + pause; check provider dashboard;
  **quota unknown** — don't assume daily refill. Retry later or use the other provider.
- Login brute-force: see `docs/DEPLOYMENT.md` (Cloudflare WAF rate limiting).

## Provider errors (5xx / timeout / network)
- `provider_*` mapped to safe codes; raw secrets never returned.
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
  exceeds browser quota. Free space; **disable "Keep a local copy"**; delete old jobs;
  `navigator.storage.persist()` is requested. Handle quota errors; not unlimited storage.
- After reload, if source missing: reselect the **same** file; fingerprint verified; completed
  chunks are not retranscribed. Private/incognito may block IndexedDB.

## Multi-track video / audio track
- `FFmpeg could not find an audio stream`: pick a track with audio; multi-track video — choose the
  correct track where offered; otherwise convert locally first. First track is not silently assumed.

## Partial results
- Failed/unknown chunks: completed chunks preserved; **Export partial transcript** /
  `needs-review`; failed chunk retry without retranscribing completed.

# Worker → Provider Streaming Proxy Spike — Evidence

**Date:** 2026-12-04
**Harness:** `spikes/worker-proxy` (Workerd 1.20261201.1 via Wrangler 4.171.0, Vitest 5.1.2, TypeScript 7.0.2)
**Status:** end-to-end run completed via `node integration.mjs` (2026-12-04) — **final: 10 passed, 0 failed**

## What was run

```powershell
# from spikes/worker-proxy
npm run typecheck   # PASS (clean)
npm run test        # PASS — 5/5 multipart unit tests (vitest)
node integration.mjs  # spawns mock-upstream.mjs (127.0.0.1:4175) + wrangler dev (127.0.0.1:8787)
```

The integration script starts both processes, waits for readiness, and runs 10
scenarios over HTTP. It always tears both processes down.

## Final results

| # | Scenario | Expected | Observed | Result |
|---|---|---|---|---|
| 1 | `GET /api/health` | 200 `{ok:true}` | 200 OK (578 ms) | **PASS** |
| 2 | `POST /api/transcribe/cohere` stream, 5 MB body | 200, `mock.transport.chunked === true`, `contentLength === null`, valid multipart, fields + bytes correct | 200; chunked; boundary ok; closing delimiter ok; fields/bytes correct; `meta.requestBytes = 5,000,000` | **PASS** |
| 3 | `POST /api/transcribe/cohere?mode=fixed`, 5 MB body | 200; upstream `contentLength` is a number equal to body bytes; `chunked === false` | **PASS** — fixed branch now assembles a fixed-length multipart body value, so the runtime set `Content-Length: 5000429` and the scenario passed | **PASS** |
| 4 | `POST /api/transcribe/groq?mode=fixed`, body shorter than declared `Content-Length` | non-200 | raw-socket fallback used; observed `status=400` | **PASS** (non-200) |
| 5 | `POST` with 24,500,000-byte body | 413 `audio_too_large` | 413, code `audio_too_large` | **PASS** |
| 6 | `POST` without auth | 401 `unauthorized` | 401, code `unauthorized` | **PASS** |
| 7 | `POST` with `Origin: https://evil.example` | 403 `origin_not_allowed` | 403, code `origin_not_allowed` (via `http.request`) | **PASS** |
| 8 | `POST` with `Content-Type: text/plain` | 415 `unsupported_media_type` | 415, code `unsupported_media_type` | **PASS** |
| 9 | `POST` with `X-Job-Id: ../../etc/passwd` | 400 `invalid_job_id` | 400, code `invalid_job_id` | **PASS** |
| 10 | `POST` with filename `../../../x y/..\..\evil name.mp3` | 200, sanitized filename | 200, filename `evil_name.mp3` | **PASS** |

**Final result: 10 passed, 0 failed.**

## Findings

### F1 — Worker module must not export non-handler bindings (blocking fix found by the end-to-end run)

`wrangler dev` failed to boot until this was changed in `spikes/worker-proxy/src/index.ts`:

```diff
- export const MAX_AUDIO_BYTES = 24_000_000;
+ const MAX_AUDIO_BYTES = 24_000_000;
```

Error before the fix: `Uncaught TypeError: Incorrect type for map entry 'MAX_AUDIO_BYTES': the provided value is not of type 'function or ExportedHandler'.`

### F2 — Streaming multipart body reaches the mock correctly (PROVEN in this run)

The stream-mode request was verified end-to-end against the local mock:

- multipart framing: boundary, closing delimiter, part names `[model, language, file]` all valid;
- `fieldValues.model = cohere-transcribe-arabic-07-2026`, `language = ar` correct;
- file part: size 5,000,000, filename `chunk-0001.mp3`, content type `audio/mpeg`, first/last 8 bytes byte-exact;
- `meta.requestBytes === 5,000,000` (the Worker counted the real body it forwarded);
- response body contains the provider text and the transport echo.

### F3 — Fixed-length path: now green

The fixed-length branch now assembles the multipart body as a fixed-length value
(`multipartBytes`: head + audio + tail) and passes it as the fetch body, so the
runtime sets `Content-Length`. The mock then received
`contentLength: 5000429 == bodyBytes: 5000429` and the scenario passed.

### F4 — Error mapping and validation behaviour verified

- 413 above cap (24,500,000 B) → `audio_too_large` (cap enforced by stream counting, not just Content-Length).
- 401 without auth → `unauthorized`; 415 wrong MIME → `unsupported_media_type`; 400 bad job id → `invalid_job_id`.
- Filename sanitization: `../../../x y/..\..\evil name.mp3` → `evil_name.mp3`.
- Short-body-in-fixed-mode → non-200 (400), i.e. length mismatch handled rather than silently truncating.

### F5 — Harness fix

Scenario 7 (CORS rejection) and scenario 4 (short body) now use Node's
`http.request` instead of a hand-rolled raw socket, which resolves the flaky
`ECONNRESET` / "fetch refused" transport issues in the test harness.

## Limitations / notes

- The mock is a local Node HTTP server; it does not reproduce real provider framing differences (e.g. multipart part headers like `Content-Disposition` extras) — it validates the essentials.
- Scenario 4 required a raw-socket fallback for the short-body case (Node `fetch` refused the streamed body with an explicit `Content-Length`), so its 400 came via that path.
- No real provider calls were made. No credentials used.

## Next step for Phase 1

Finish nothing else in Phase 0 that is locally actionable. The remaining Phase 0 items are credential-gated (live Cohere 15-min / fallback / accuracy / provider-side chunked acceptance / Worker CPU).

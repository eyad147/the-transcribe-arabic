# Arabic Lecture Transcriber

Personal-use, Arabic-first lecture transcription web app.

- Browser-side audio processing (FFmpeg.wasm) → chunked uploads → transcription.
- Cohere Transcribe Arabic primary; Groq Whisper Large v3 backup/timestamp provider.
- Optional Gemini text clean-up (off by default, see ADR-005).

## Prerequisites

- Node.js 24+ and npm 11+.
- (Optional for audio conversion spikes / tests) FFmpeg on PATH.
- (For browser E2E) `@playwright/test` (npm dev dependency) plus the Chromium browser:
  `npx playwright install chromium`.

## Getting started

```bash
npm install
npm run dev            # frontend dev server (Vite)
npm run build          # production frontend build
npm run typecheck      # TypeScript checks for frontend, worker, shared, e2e
npm run lint           # ESLint across all workspaces
npm run format         # Prettier write
npm run format:check   # Prettier check (CI-friendly)
npm run test           # unit tests (Vitest)
npm run test:e2e       # browser E2E (Playwright + mocked APIs; needs `npx playwright install chromium`)
npm run worker:dev     # local Cloudflare Worker
npm run worker:deploy  # deploy Worker (explicit; requires approval)
```

Phases 0-2 are complete per TASKS.md; the browser UI (dashboard, job progress, transcript editor,
history, settings), the browser audio engine stack, and the export layer are implemented and verified
with unit tests plus a local end-to-end browser run (login -> upload -> convert -> transcribe -> export).
Local Worker check: npm run worker:dev, then GET http://127.0.0.1:8787/api/health
-> {ok:true,service:arabic-lecture-transcriber,version:0.1.0}.

## Deployment

- Frontend: GitHub Actions workflow at .github/workflows/deploy-pages.yml builds frontend/ and
  publishes it to GitHub Pages (manual dispatch or push to main). The production Vite base is
  /the-transcribe-arabic/, so the deployed app lives at
  https://<user>.github.io/the-transcribe-arabic/. FFmpeg core/worker assets are bundled through
  Vite ?url imports, so they resolve under the subpath automatically. CI (.github/workflows/ci.yml)
  runs lint, format:check, typecheck, test, and build on every push/PR.
- Worker: npm run worker:deploy (explicit; requires approval - never run automatically from CI).

## Status

Phases 0-2 are complete per TASKS.md; the browser UI (dashboard, job progress, transcript editor,
history, settings), the browser audio engine stack, and the export layer are implemented and verified
with unit tests plus a local end-to-end browser run (login -> upload -> convert -> transcribe -> export).
Remaining work: accuracy benchmarks, production deployment/WAF/secrets, full-system real-audio validation, optional PDF export, and a real automated e2e suite; see TASKS.md.

## Automated browser E2E (local, mocked)

`npm run test:e2e` runs the Playwright suite in `e2e/` against the Vite dev server (started
automatically via `webServer` in `playwright.config.ts`; reuse an already-running dev server with
`reuseExistingServer`).

- Chromium is required locally: `npx playwright install chromium`.
- Tests use synthetic fixtures only (a generated silent PCM WAV) and mock every API surface the app
  calls: `POST /api/auth/session`, `GET /api/health`, `GET /api/capabilities`, `POST /api/transcribe/*`,
  and `POST /api/clean`. No provider keys, real audio, or real transcripts are involved, and no live
  provider call is made.
- Current coverage: app shell (login screen, no API calls when signed out), login (mocked session
  success/failure), and a mocked transcription -> transcript -> TXT/DOCX export smoke test.
- The suite deliberately does not cover full recovery/refresh flows or real provider audio; those
  remain open items in TASKS.md.

CI (`.github/workflows/ci.yml`) intentionally does not run the Playwright suite yet; it runs lint,
format:check, typecheck, unit tests, and build. Wiring the e2e job into CI is an optional follow-up
until the local suite is stable on hosted runners.


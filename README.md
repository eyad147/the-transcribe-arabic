# Arabic Lecture Transcriber

Personal-use, Arabic-first lecture transcription web app.

- Browser-side audio processing (FFmpeg.wasm) → chunked uploads → transcription.
- Cohere Transcribe Arabic primary; Groq Whisper Large v3 backup/timestamp provider.
- Optional Gemini text clean-up (off by default, see ADR-005).

## Prerequisites

- Node.js 24+ and npm 11+.
- (Optional for audio conversion spikes / tests) FFmpeg on PATH.

## Getting started

```bash
npm install
npm run dev            # frontend dev server (Vite)
npm run build          # production frontend build
npm run typecheck      # TypeScript checks for frontend, worker, shared
npm run lint           # ESLint across all workspaces
npm run format         # Prettier write
npm run format:check   # Prettier check (CI-friendly)
npm run test           # unit tests (Vitest)
npm run test:e2e       # browser E2E (placeholder until the UI lands)
npm run worker:dev     # local Cloudflare Worker
npm run worker:deploy  # deploy Worker (explicit; requires approval)
```

Phase 1 scaffold status: frontend shell, Worker health handler, shared types are in place and every
root verification script (`lint`, `typecheck`, `test`, `build`) runs green without any real
provider secrets. Local Worker check: `npm run worker:dev`, then `GET http://127.0.0.1:8787/api/health`
→ `{"ok":true,"service":"arabic-lecture-transcriber","version":"0.0.0"}`.

## Deployment

- Frontend: GitHub Actions workflow at .github/workflows/deploy-pages.yml builds frontend/ and
  publishes it to GitHub Pages (manual dispatch or push to main). The production Vite base is
  /the-transcribe-arabic/, so the deployed app lives at
  https://<user>.github.io/the-transcribe-arabic/. FFmpeg core/worker assets are bundled through
  Vite ?url imports, so they resolve under the subpath automatically. CI (.github/workflows/ci.yml)
  runs lint, typecheck, test, and build on every push/PR.
- Worker: npm run worker:deploy (explicit; requires approval - never run automatically from CI).

## Status

Phases 0-2 are complete per TASKS.md; the browser UI (dashboard, job progress, transcript editor,
history, settings), the browser audio engine stack, and the export layer are implemented and verified
with unit tests plus a local end-to-end browser run (login -> upload -> convert -> transcribe -> export).
Remaining work: Phases 3-12 per the task plan, final accuracy benchmark, and deployment smoke tests.


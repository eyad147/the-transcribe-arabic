# Deployment

Personal, single-user app. Two parts deploy separately.

## Frontend → GitHub Pages

- Workflow `.github/workflows/deploy-pages.yml` builds `frontend/` and publishes `frontend/dist`
  (push to `main`, or manual dispatch). CI (`.github/workflows/ci.yml`) runs lint/typecheck/test/build.
- **Production base path** is `/the-transcribe-arabic/` (override `VITE_BASE_PATH`). FFmpeg core +
  worker assets are emitted by Vite `?url` imports and resolve under the subpath automatically.
- **GitHub Pages repository visibility:** GitHub Free Pages generally needs a **public** repository.
  Source code may be public; secrets and user data must not be. Nothing sensitive is committed;
  `.env`, `.dev.vars`, audio, transcripts, local DBs are git-ignored.
- **Route fallback:** the app uses hash routes (`#/job/:id`, …), so no server rewrites are required.
- **Provider keys are NOT in the frontend.** The built bundle contains no `COHERE_API_KEY`,
  `GROQ_API_KEY`, `GEMINI_API_KEY`, `APP_PASSWORD`, or `SESSION_SIGNING_SECRET`.

## Worker → Cloudflare

- Command: `npm run worker:deploy` (`wrangler deploy`). **Never run automatically from CI/PRs.**
- `wrangler.toml` pins `compatibility_date`; only required bindings. No paid-only features are
  required by the app; verify current Cloudflare Worker limits (CPU/memory/request-body/rate) in
  official docs at deploy time — they change.
- **Login (`wrangler login`)** then `npx wrangler deploy --name alt-worker`, or set account via
  environment. Local dev: `npm run worker:dev` (`wrangler dev`), secrets from `worker/.dev.vars`
  (git-ignored; see `.dev.vars.example`).
- **Secrets** (set with `npx wrangler secret put NAME` or dashboard; never commit):
  `APP_PASSWORD`, `SESSION_SIGNING_SECRET`, `COHERE_API_KEY`, `GROQ_API_KEY`, optional `GEMINI_API_KEY`
  (+ optional `GEMINI_MODEL`, `ALLOWED_ORIGINS`, `SESSION_TTL_SECONDS`, `APP_VERSION`,
  `ALLOW_DEV_UPSTREAM` — **must be `1`-off in production**; it only enables dev upstream overrides).
- **Production CORS**: `ALLOWED_ORIGINS` = exact GitHub Pages origin, e.g.
  `https://<user>.github.io` plus any explicit localhost dev origins. CORS is not authentication;
  the signed session token is. `GET /api/health` is the only unauthenticated route.
- **Local dev secrets** placeholders live in `worker/.dev.vars`; templates `.dev.vars.example` /
  `.env.example` contain dummy values only. Local Worker URL `http://127.0.0.1:8787` is in the
  Worker CORS allowlist defaults.

## Login rate limiting (brute force)

- The app does **not** rely on in-memory counters or eventually-consistent KV as strict global
  rate limiting.
- **Configure Cloudflare's supported mechanism at deploy time** for `POST /api/auth/session`, e.g.
  **WAF / Security Events rate limiting rule** targeting that path (or **Cloudflare Rate Limiting**
  if your plan supports it; Turnstile is not wired into the login form by default).
- **Plan/domain constraints:** availability depends on your Cloudflare plan and on having the
  domain/proxied Worker route in your account; Free plans have reduced WAF limits. Verify current
  capabilities in the Cloudflare dashboard. A weak `APP_PASSWORD` defeats everything else — use a
  long random value.
- Session tokens are short-lived signed (HMAC-SHA256, default 8h; `SESSION_TTL_SECONDS`).

## Free-tier / quota

- Cohere Arabic, Groq, and Gemini free allowances are **best-effort and can change**; **not
  permanent**. Check official docs + your provider dashboard. The app shows quota as **unknown**
  and tracks only **local per-job** counts. Sequential one-chunk-at-a-time processing limits blast
  radius. No paid service is added.

## Key rotation & logout

- **Rotate:** re-issue `APP_PASSWORD`, `SESSION_SIGNING_SECRET`, `COHERE_API_KEY`, `GROQ_API_KEY`,
  `GEMINI_API_KEY`; `npx wrangler secret put NAME` (new value replaces old; redeploy not required
  for secrets but restart `wrangler dev` locally). Rotating `SESSION_SIGNING_SECRET` invalidates
  all existing session tokens.
- **Logout:** "Sign out" clears sessionStorage token + in-memory copy (not the password; it's never
  stored). Logout does not delete local IndexedDB data.
- **Delete local data:** Settings → delete a job (removes chunks, transcript, usage, stored copy)
  or "Delete all local job data"; IndexedDB cleared. Also clear browser site data.

## Health check

- `GET /api/health` → `{"ok":true,...}`; `GET /api/capabilities` (signed) shows configured providers
  + `cleanup.configured`; in-app **Ping Worker** + **Check connection**. Health reveals no secrets.

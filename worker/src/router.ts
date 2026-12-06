import {
  APP_VERSION,
  LIMITS,
  PROVIDER_CAPABILITIES,
  PROVIDERS,
  authSessionSchema,
  createOpaqueId,
  type ApiErrorResponse,
  type AuthSessionSuccessResponse,
  type CapabilitiesResponse,
  type HealthResponse,
} from '@alt/shared';
import { handleClean } from './clean';
import type { Env } from './env';
import {
  HttpError,
  corsHeaders,
  errorResponse,
  isOriginAllowed,
  jsonResponse,
  resolveAllowedOrigins,
} from './http';
import { providerConfig } from './providers';
import {
  createSessionToken,
  parseBearerToken,
  sessionTtlSeconds,
  verifyPassword,
  verifySessionToken,
} from './session';
import { handleTranscribe, type HandlerDeps } from './transcribe';

export interface RouterDeps extends HandlerDeps {
  cleanFetchImpl?: typeof fetch;
  cleanTimeoutMs?: number;
}

const MAX_AUTH_BODY_BYTES = 4 * 1024;

async function readBodyText(
  request: Request,
  maxBytes: number,
  code: 'text_too_large' | 'invalid_request',
) {
  const declared = request.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    throw new HttpError(413, code, 'The request body is too large.');
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new HttpError(413, code, 'The request body is too large.');
  }
  return text;
}

async function requireSession(request: Request, env: Env): Promise<void> {
  if (!env.SESSION_SIGNING_SECRET) {
    throw new HttpError(503, 'server_error', 'Session signing is not configured on this Worker.');
  }
  const token = parseBearerToken(request.headers.get('authorization'));
  if (!token) throw new HttpError(401, 'unauthorized', 'A signed session token is required.');
  const result = await verifySessionToken(token, env.SESSION_SIGNING_SECRET);
  if (!result.ok) {
    throw new HttpError(401, 'unauthorized', 'The session token is invalid or expired.');
  }
}

async function handleSession(
  request: Request,
  env: Env,
  cors: Record<string, string>,
): Promise<Response> {
  if (!env.APP_PASSWORD || !env.SESSION_SIGNING_SECRET) {
    throw new HttpError(503, 'server_error', 'Authentication is not configured on this Worker.');
  }

  // Cloudflare rate limiting bindings are per-colo and eventually consistent;
  // the deployment guide additionally requires a WAF rate-limiting rule.
  if (env.LOGIN_RATE_LIMITER) {
    try {
      const result = await env.LOGIN_RATE_LIMITER.limit({ key: 'app-login' });
      if (!result.success) {
        throw new HttpError(
          429,
          'rate_limited',
          'Too many sign-in attempts. Try again shortly.',
          60,
        );
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // A misconfigured limiter must not lock the owner out.
    }
  }

  const raw = await readBodyText(request, MAX_AUTH_BODY_BYTES, 'invalid_request');
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body must be JSON.');
  }
  const parsed = authSessionSchema.safeParse(json);
  if (!parsed.success) {
    throw new HttpError(400, 'invalid_request', 'A password is required.');
  }

  const matches = await verifyPassword(parsed.data.password, env.APP_PASSWORD);
  if (!matches) {
    throw new HttpError(401, 'unauthorized', 'Incorrect password.');
  }

  const session = await createSessionToken(env.SESSION_SIGNING_SECRET, {
    ttlSeconds: sessionTtlSeconds(env),
  });
  const payload: AuthSessionSuccessResponse = {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
  };
  return jsonResponse(payload, 200, { ...cors, 'cache-control': 'no-store' });
}

function capabilities(env: Env): CapabilitiesResponse {
  return {
    ok: true,
    version: APP_VERSION,
    providers: PROVIDERS.map((id) => ({
      id,
      configured: providerConfig(id, env) !== null,
      timestamps: PROVIDER_CAPABILITIES[id].timestamps,
    })),
    cleanup: { configured: Boolean(env.GEMINI_API_KEY) },
    limits: {
      maxAudioBytes: LIMITS.maxAudioBytes,
      maxCleanTextChars: LIMITS.maxCleanTextChars,
    },
  };
}

const KNOWN_PATHS: Record<string, string> = {
  '/api/health': 'GET',
  '/api/capabilities': 'GET',
  '/api/auth/session': 'POST',
  '/api/transcribe/cohere': 'POST',
  '/api/transcribe/groq': 'POST',
  '/api/clean': 'POST',
};

/** Exported for unit tests; the Worker entry only default-exports the handler. */
export async function handleRequest(
  request: Request,
  env: Env,
  deps: RouterDeps = {},
): Promise<Response> {
  const requestId = createOpaqueId('req');
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const allowedOrigins = resolveAllowedOrigins(env);

  if (!isOriginAllowed(origin, allowedOrigins)) {
    return errorResponse(
      new HttpError(403, 'origin_not_allowed'),
      requestId,
      corsHeaders(null, allowedOrigins),
    );
  }
  const cors = corsHeaders(origin, allowedOrigins);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'cache-control': 'no-store' } });
  }

  const expectedMethod = KNOWN_PATHS[url.pathname];
  if (!expectedMethod) {
    return errorResponse(new HttpError(404, 'not_found'), requestId, cors);
  }
  if (request.method !== expectedMethod) {
    const response = errorResponse(new HttpError(405, 'method_not_allowed'), requestId, cors);
    response.headers.set('allow', expectedMethod);
    return response;
  }

  try {
    if (url.pathname === '/api/health') {
      const health: HealthResponse = {
        ok: true,
        service: 'arabic-lecture-transcriber',
        version: APP_VERSION,
        time: new Date().toISOString(),
      };
      return jsonResponse(health, 200, { ...cors, 'cache-control': 'no-store' });
    }

    if (url.pathname === '/api/auth/session') {
      return await handleSession(request, env, cors);
    }

    await requireSession(request, env);

    if (url.pathname === '/api/capabilities') {
      return jsonResponse(capabilities(env), 200, { ...cors, 'cache-control': 'no-store' });
    }

    if (url.pathname === '/api/transcribe/cohere') {
      return await handleTranscribe(request, env, 'cohere', cors, requestId, deps);
    }

    if (url.pathname === '/api/transcribe/groq') {
      return await handleTranscribe(request, env, 'groq', cors, requestId, deps);
    }

    return await handleClean(request, env, cors, requestId, {
      ...(deps.cleanFetchImpl ? { fetchImpl: deps.cleanFetchImpl } : {}),
      ...(deps.cleanTimeoutMs ? { timeoutMs: deps.cleanTimeoutMs } : {}),
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return errorResponse(error, requestId, cors);
    }
    const safe: ApiErrorResponse = {
      ok: false,
      error: { code: 'server_error', message: 'Unexpected server error.', requestId },
    };
    return jsonResponse(safe, 500, cors);
  }
}

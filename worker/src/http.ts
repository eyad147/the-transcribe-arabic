import type { ApiError, ErrorCode } from '@alt/shared';
import type { Env } from './env';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message ?? code);
    this.name = 'HttpError';
  }
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' } as const;

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

export function errorResponse(
  error: HttpError,
  requestId: string,
  cors: Record<string, string>,
): Response {
  const payload: ApiError = {
    code: error.code,
    ...(error.message ? { message: error.message } : {}),
    ...(error.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
    requestId,
  };
  const headers: Record<string, string> = { ...cors, ...JSON_HEADERS, 'cache-control': 'no-store' };
  if (error.retryAfterSeconds !== undefined) {
    headers['retry-after'] = String(error.retryAfterSeconds);
  }
  return new Response(JSON.stringify({ ok: false, error: payload }), {
    status: error.status,
    headers,
  });
}

/**
 * Exact origin allow-list. CORS is a browser guard only, never authentication;
 * every non-health route still requires a signed session token.
 */
export function resolveAllowedOrigins(env: Env): string[] {
  const configured = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const defaults = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173'];
  return [...new Set([...configured, ...defaults])];
}

export function corsHeaders(
  origin: string | null,
  allowedOrigins: string[],
): Record<string, string> {
  const headers: Record<string, string> = {
    vary: 'Origin',
  };
  if (origin && allowedOrigins.includes(origin)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    headers['access-control-allow-headers'] =
      'authorization, content-type, x-job-id, x-chunk-id, x-idempotency-key, x-audio-filename, x-language';
    headers['access-control-expose-headers'] = 'retry-after, x-request-id';
    headers['access-control-max-age'] = '600';
  }
  return headers;
}

export function isOriginAllowed(origin: string | null, allowedOrigins: string[]): boolean {
  // Same-origin/non-browser requests send no Origin header.
  if (origin === null) return true;
  return allowedOrigins.includes(origin);
}

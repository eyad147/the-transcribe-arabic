import type { ErrorCode } from '@alt/shared';
import { ApiError } from '../api/client';

const CLEANUP_ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  unauthorized: 'Your session expired. Sign in again.',
  origin_not_allowed: 'This browser origin is not allowed. Check ALLOWED_ORIGINS on the Worker.',
  rate_limited: 'Too many attempts. Wait a moment and try again.',
  provider_not_configured: 'Clean-up is not configured. Check the Worker provider settings.',
  cleanup_disabled:
    'Clean-up is not configured. Set GEMINI_API_KEY on the Worker, redeploy, then reconnect.',
  provider_network_error: 'Could not reach the clean-up provider. Check Worker connectivity.',
  provider_timeout: 'The clean-up provider timed out. Retry; check provider status if it persists.',
  provider_auth_failed:
    'The clean-up provider rejected the server credentials. Check GEMINI_API_KEY and permissions.',
  provider_rate_limited:
    'The clean-up provider rate limit was reached. Wait, then retry; check provider quota if it persists.',
  provider_unavailable:
    'The clean-up provider is unavailable right now. Retry later or check provider status.',
  provider_bad_request:
    'The clean-up provider rejected this request. Check model/configuration or try a shorter section.',
  provider_invalid_response:
    'The clean-up provider returned an unreadable or empty response. Retry or check provider status.',
  cleanup_blocked:
    'Clean-up was blocked by the provider safety filter. Verbatim text is unchanged.',
  server_error: 'Clean-up failed on the Worker. Check Worker logs or request id.',
};

export function formatCleanError(caught: unknown, fallback = 'Clean-up failed.'): string {
  if (!(caught instanceof ApiError))
    return caught instanceof Error ? caught.message || fallback : fallback;

  const message = CLEANUP_ERROR_MESSAGES[caught.code] || caught.message || fallback;
  const requestSuffix = caught.requestId ? ` Request id: ${caught.requestId}` : '';
  return `${message}${requestSuffix}`;
}

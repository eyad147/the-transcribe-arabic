export const ERROR_CODES = [
  'unauthorized',
  'origin_not_allowed',
  'method_not_allowed',
  'not_found',
  'invalid_json',
  'invalid_request',
  'rate_limited',
  'unsupported_media_type',
  'audio_too_large',
  'empty_body',
  'content_length_invalid',
  'invalid_job_id',
  'invalid_chunk_id',
  'invalid_idempotency_key',
  'invalid_filename',
  'text_too_large',
  'text_too_short',
  'attempt_limit_exceeded',
  'provider_not_configured',
  'provider_network_error',
  'provider_timeout',
  'provider_auth_failed',
  'provider_rate_limited',
  'provider_unavailable',
  'provider_bad_request',
  'provider_invalid_response',
  'cleanup_disabled',
  'cleanup_blocked',
  'server_error',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiError {
  code: ErrorCode;
  message?: string;
  /** Present on 429/503 so the client can honour the provider's retry window. */
  retryAfterSeconds?: number;
  /** Request-scoped correlation id; never contains provider secrets. */
  requestId?: string;
}

export interface ApiErrorResponse {
  ok: false;
  error: ApiError;
}

export function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (typeof value !== 'object' || value === null) return false;
  const maybe = value as { ok?: unknown; error?: { code?: unknown } };
  return maybe.ok === false && typeof maybe.error?.code === 'string';
}

/** Errors worth retrying automatically (transient). Everything else needs user action. */
export const RETRYABLE_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'provider_network_error',
  'provider_timeout',
  'provider_rate_limited',
  'provider_unavailable',
  'server_error',
]);

export function isRetryableError(code: ErrorCode): boolean {
  return RETRYABLE_ERROR_CODES.has(code);
}

/** Compact, user-facing wording. UI may override with more context. */
export const ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  unauthorized: 'Your session expired. Sign in again.',
  origin_not_allowed: 'This browser origin is not allowed to call the API.',
  method_not_allowed: 'Unsupported method for this endpoint.',
  not_found: 'Endpoint not found.',
  invalid_json: 'The request body was not valid JSON.',
  invalid_request: 'The request was malformed.',
  rate_limited: 'Too many attempts. Wait a moment and try again.',
  unsupported_media_type: 'Unsupported audio format. Use MP3, OGG, FLAC, or WAV.',
  audio_too_large: 'This audio chunk is larger than the 24 MB upload limit.',
  empty_body: 'The audio upload was empty.',
  content_length_invalid: 'The declared Content-Length was invalid.',
  invalid_job_id: 'The job id was missing or malformed.',
  invalid_chunk_id: 'The chunk id was missing or malformed.',
  invalid_idempotency_key: 'The idempotency key was missing or malformed.',
  invalid_filename: 'The audio filename was rejected.',
  text_too_large: 'The text is too long for one clean-up request.',
  text_too_short: 'The text is too short to clean up.',
  attempt_limit_exceeded: 'Too many attempts for this chunk. Review it and retry manually.',
  provider_not_configured: 'That provider is not configured on the server.',
  provider_network_error: 'Could not reach the transcription provider.',
  provider_timeout: 'The transcription provider timed out.',
  provider_auth_failed: 'The provider rejected the server credentials.',
  provider_rate_limited: 'The provider rate limit was reached.',
  provider_unavailable: 'The transcription provider is unavailable right now.',
  provider_bad_request: 'The provider rejected this chunk.',
  provider_invalid_response: 'The provider returned an unreadable response.',
  cleanup_disabled: 'Clean-up is disabled because no Gemini key is configured.',
  cleanup_blocked: 'Clean-up was blocked by the provider safety filter.',
  server_error: 'Unexpected server error.',
};

export function describeError(error: { code: ErrorCode; message?: string }): string {
  return error.message?.trim() || ERROR_MESSAGES[error.code] || 'Unexpected error.';
}

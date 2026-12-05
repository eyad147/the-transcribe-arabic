export type ProviderId = 'cohere' | 'groq';

export type ErrorCode =
  | 'unauthorized'
  | 'origin_not_allowed'
  | 'unsupported_media_type'
  | 'audio_too_large'
  | 'invalid_job_id'
  | 'invalid_chunk_id'
  | 'invalid_idempotency_key'
  | 'provider_network_error'
  | 'provider_auth_failed'
  | 'provider_unavailable'
  | 'provider_bad_request'
  | 'provider_invalid_response'
  | 'content_length_mismatch'
  | 'not_found';

export interface ProviderResult {
  ok: boolean;
  provider: ProviderId;
  model: string;
  text: string | null;
  meta?: {
    requestBytes?: number;
    elapsedMs?: number;
  };
  error?: {
    code: ErrorCode;
    message?: string;
  };
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
}

export function healthResponse(version: string): HealthResponse {
  return {
    ok: true,
    service: 'arabic-lecture-transcriber',
    version,
  };
}

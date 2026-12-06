import type { ErrorCode, ProviderId, TranscriptSegment } from '@alt/shared';
import type { Env, ProviderConfig } from './env';

export const COHERE_MODEL = 'cohere-transcribe-arabic-07-2026';
export const GROQ_MODEL = 'whisper-large-v3';

const COHERE_UPSTREAM = 'https://api.cohere.com/v2/audio/transcriptions';
const GROQ_UPSTREAM = 'https://api.groq.com/openai/v1/audio/transcriptions';

function devOverride(env: Env, value: string | undefined, fallback: string): string {
  if (env.ALLOW_DEV_UPSTREAM === '1' && value) return value;
  return fallback;
}

/**
 * Server-controlled provider configuration. The browser can choose *which*
 * provider route to call, never the model, URL, or injected fields.
 */
export function providerConfig(id: ProviderId, env: Env): ProviderConfig | null {
  if (id === 'cohere') {
    if (!env.COHERE_API_KEY) return null;
    return {
      id: 'cohere',
      label: 'Cohere Arabic',
      upstreamUrl: devOverride(env, env.COHERE_BASE_URL, COHERE_UPSTREAM),
      model: COHERE_MODEL,
      // Field order is a documented upstream requirement: Cohere rejects a
      // multipart body where `file` precedes `model`/`language`.
      fields: [
        ['model', COHERE_MODEL],
        ['language', 'ar'],
      ],
      timestamps: false,
    };
  }

  if (!env.GROQ_API_KEY) return null;
  return {
    id: 'groq',
    label: 'Groq Whisper',
    upstreamUrl: devOverride(env, env.GROQ_BASE_URL, GROQ_UPSTREAM),
    model: GROQ_MODEL,
    fields: [
      ['model', GROQ_MODEL],
      ['response_format', 'verbose_json'],
      ['timestamp_granularities[]', 'segment'],
    ],
    timestamps: true,
  };
}

export function providerApiKey(id: ProviderId, env: Env): string | null {
  const key = id === 'cohere' ? env.COHERE_API_KEY : env.GROQ_API_KEY;
  return key && key.trim().length > 0 ? key : null;
}

/** The Worker always pins Arabic-dominant lectures to `ar` unless overridden per request. */
export function languageField(
  config: ProviderConfig,
  language: 'ar' | 'en',
): Array<[string, string]> {
  // Groq accepts a language field too; Cohere requires it. Insert it after the
  // model field but before the file part.
  const fields = config.fields.filter(([name]) => name !== 'language');
  const modelIndex = fields.findIndex(([name]) => name === 'model');
  const insertAt = modelIndex === -1 ? 0 : modelIndex + 1;
  const withoutLanguage = [...fields];
  withoutLanguage.splice(insertAt, 0, ['language', language]);
  return withoutLanguage;
}

/* ------------------------------------------------------------ responses ---- */

export interface ParsedTranscription {
  text: string;
  segments?: TranscriptSegment[];
  language?: string;
}

export class ProviderResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderResponseError';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

export function parseCohereResponse(payload: unknown): ParsedTranscription {
  const record = asRecord(payload);
  const text = record?.text;
  if (typeof text !== 'string') {
    throw new ProviderResponseError('Cohere response did not include a text field');
  }
  return { text };
}

function parseSegments(value: unknown): TranscriptSegment[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const segments: TranscriptSegment[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const text = record?.text;
    const start = record?.start;
    const end = record?.end;
    if (typeof text !== 'string' || typeof start !== 'number' || typeof end !== 'number') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    segments.push({ start, end, text });
  }
  return segments.length > 0 ? segments : undefined;
}

export function parseGroqResponse(payload: unknown): ParsedTranscription {
  const record = asRecord(payload);
  const text = record?.text;
  if (typeof text !== 'string') {
    throw new ProviderResponseError('Groq response did not include a text field');
  }
  const segments = parseSegments(record?.segments);
  const language = typeof record?.language === 'string' ? record.language : undefined;
  return { text, ...(segments ? { segments } : {}), ...(language ? { language } : {}) };
}

export function parseProviderResponse(id: ProviderId, payload: unknown): ParsedTranscription {
  return id === 'cohere' ? parseCohereResponse(payload) : parseGroqResponse(payload);
}

/* --------------------------------------------------------------- errors ---- */

export interface MappedUpstreamError {
  code: ErrorCode;
  retryAfterSeconds?: number;
  /** HTTP status the Worker returns to the browser. */
  status: number;
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed), 3600);
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  const seconds = Math.ceil((date - Date.now()) / 1000);
  return Math.min(Math.max(seconds, 0), 3600);
}

export function mapUpstreamFailure(
  status: number,
  retryAfterHeader: string | null,
): MappedUpstreamError {
  const retryAfterSeconds = parseRetryAfter(retryAfterHeader);

  if (status === 401 || status === 403) {
    return { code: 'provider_auth_failed', status: 502 };
  }
  if (status === 429) {
    return {
      code: 'provider_rate_limited',
      status: 429,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }
  if (status === 408) {
    return { code: 'provider_timeout', status: 504 };
  }
  if (status === 413) {
    return { code: 'audio_too_large', status: 413 };
  }
  if (status >= 500) {
    return {
      code: 'provider_unavailable',
      status: 503,
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };
  }
  if (status === 400 || status === 415 || status === 422) {
    return { code: 'provider_bad_request', status: 422 };
  }
  return { code: 'provider_bad_request', status: 422 };
}

/** Whether a failed first attempt is worth retrying with a fixed-length body. */
export function shouldRetryWithFixedLength(status: number): boolean {
  return status === 411;
}

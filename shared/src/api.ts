import { z } from 'zod';
import {
  ACCEPTED_AUDIO_MIME_TYPES,
  AUDIO_FILE_EXTENSIONS,
  MAX_AUDIO_BYTES,
  MAX_CLEAN_OUTLINE_CHARS,
  MAX_CLEAN_PROMPT_CHARS,
  MAX_CLEAN_TEXT_CHARS,
  MIN_CLEAN_TEXT_CHARS,
  type LanguageCode,
  type ProviderId,
} from './constants';

/* ------------------------------------------------------------------ IDs ---- */

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export type IdKind = 'job' | 'chunk' | 'idempotency';

export function isValidOpaqueId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/** Crypto-random, URL-safe opaque id (browser and Worker both have Web Crypto). */
export function createOpaqueId(prefix?: string): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return prefix ? `${prefix}_${out}` : out;
}

/* --------------------------------------------------------------- Headers ---- */

export const REQUEST_HEADERS = {
  jobId: 'x-job-id',
  chunkId: 'x-chunk-id',
  idempotencyKey: 'x-idempotency-key',
  audioFilename: 'x-audio-filename',
  language: 'x-language',
  provider: 'x-provider',
} as const;

export interface AudioRequestHeaders {
  jobId: string;
  chunkId: string;
  idempotencyKey: string;
  filename: string;
  contentType: string;
  language: LanguageCode;
}

export function normalizeMimeType(value: string | null | undefined): string {
  return (value ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

export function isAcceptedAudioMime(value: string): boolean {
  return (ACCEPTED_AUDIO_MIME_TYPES as readonly string[]).includes(value);
}

export function extensionForMime(mimeType: string): string {
  return AUDIO_FILE_EXTENSIONS[mimeType] ?? 'mp3';
}

/**
 * Reduce a client-supplied filename to a safe leaf name. The result is only
 * used as multipart metadata, never as a path, but strict allow-listing keeps
 * header injection and confusing names out of provider logs.
 */
export function sanitizeFilename(raw: string | null | undefined, mimeType: string): string {
  const fallbackExtension = extensionForMime(mimeType);
  const fallback = `chunk.${fallbackExtension}`;
  if (!raw) return fallback;

  const leaf = raw.split(/[\\/]/).pop() ?? '';
  const extensionMatch = leaf.match(/\.([A-Za-z0-9]{1,8})$/);
  const extension = extensionMatch?.[1]?.toLowerCase();
  const rawStem = extensionMatch ? leaf.slice(0, extensionMatch.index) : leaf;
  const stem = rawStem
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70);

  if (stem.length < 2) return fallback;
  return `${stem}.${extension ?? fallbackExtension}`.slice(0, 80);
}

/* ------------------------------------------------------------- Responses ---- */

export interface TranscriptSegment {
  /** Seconds from the start of the *chunk*. The client adds the chunk offset. */
  start: number;
  end: number;
  text: string;
}

export interface TranscribeSuccessResponse {
  ok: true;
  provider: ProviderId;
  /** Server-chosen model identifier; informational only. */
  model: string;
  text: string;
  segments?: TranscriptSegment[];
  language?: string;
  meta: {
    requestBytes: number;
    elapsedMs: number;
    attempts: number;
    /** True when the upload was buffered because the stream could not be sent. */
    buffered: boolean;
  };
  requestId: string;
}

export interface AuthSessionSuccessResponse {
  ok: true;
  token: string;
  /** Unix epoch milliseconds. */
  expiresAt: number;
}

export interface CleanSuccessResponse {
  ok: true;
  model: string;
  text: string;
  meta: {
    inputChars: number;
    outputChars: number;
    elapsedMs: number;
    truncated: boolean;
  };
  requestId: string;
}

export interface CapabilitiesResponse {
  ok: true;
  version: string;
  providers: Array<{
    id: ProviderId;
    configured: boolean;
    timestamps: boolean;
  }>;
  cleanup: {
    configured: boolean;
  };
  limits: {
    maxAudioBytes: number;
    maxCleanTextChars: number;
  };
}

export interface HealthResponse {
  ok: true;
  service: string;
  version: string;
  time: string;
}

/* ------------------------------------------------------- Request schemas ---- */

export const authSessionSchema = z.object({
  password: z.string().min(1).max(512),
});
export type AuthSessionRequest = z.infer<typeof authSessionSchema>;

/**
 * The Arabic lecture clean-up pipeline has three server prompts:
 * - `outline`: Pass 1, headings and logical segment plan only.
 * - `section`: Pass 2, clean one transcript slice against the full outline.
 * - `appendices`: glossary + textual review list after all slices are merged.
 *
 * Generic Send-to-AI mode uses one more:
 * - `raw`: the user message is the supplied text verbatim, with no added
 *   instructions; the Settings system prompt is the sole instruction.
 */
export const CLEAN_PHASES = ['outline', 'section', 'appendices', 'raw'] as const;
export type CleanPhase = (typeof CLEAN_PHASES)[number];

export const cleanRequestSchema = z.object({
  text: z.string().min(MIN_CLEAN_TEXT_CHARS).max(MAX_CLEAN_TEXT_CHARS),
  /**
   * Optional preceding-context window (about 100 words). It is prompt context
   * only; the model is told not to repeat or clean it. The two-pass pipeline
   * sends only the current slice in section requests.
   */
  context: z.string().max(2000).optional(),
  /** Optional dialect hint used in the prompt only. */
  dialect: z.string().max(80).optional(),
  /** Omitted by older callers and treated as a single `section` request. */
  phase: z.enum(CLEAN_PHASES).optional(),
  /**
   * The exact system prompt sent to the AI as the sole system instruction;
   * nothing is appended by the server. Surrounding whitespace is trimmed and an
   * empty value is rejected, so the request always carries a real prompt.
   */
  cleanPrompt: z.string().trim().min(1).max(MAX_CLEAN_PROMPT_CHARS),
  /** Full Pass 1 outline, supplied as reference for every Pass 2 slice. */
  outline: z.string().max(MAX_CLEAN_OUTLINE_CHARS).optional(),
  /** 1-based position of the current slice, used to keep Pass 2 bounded. */
  sectionIndex: z.number().int().min(1).max(10_000).optional(),
  sectionCount: z.number().int().min(1).max(10_000).optional(),
});
export type CleanRequest = z.infer<typeof cleanRequestSchema>;

export const TRANSCRIBE_LANGUAGE_VALUES = ['ar', 'en'] as const satisfies readonly LanguageCode[];

export function parseLanguage(value: string | null | undefined): LanguageCode {
  const normalized = (value ?? '').trim().toLowerCase();
  return normalized === 'en' ? 'en' : 'ar';
}

/** Human-readable byte size used in UI validation messages. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const LIMITS = {
  maxAudioBytes: MAX_AUDIO_BYTES,
  maxCleanTextChars: MAX_CLEAN_TEXT_CHARS,
} as const;

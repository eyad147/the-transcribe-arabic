/**
 * Provider-neutral constants shared by the browser app and the Worker.
 *
 * These values are limits and identifiers of *our* API contract. Provider model
 * IDs and upstream URLs deliberately do NOT live here: they are server-side
 * configuration the browser must never influence.
 */

export const PROVIDERS = ['cohere', 'groq'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

/** Conservative per-chunk upload cap. Kept below the documented 25 MB provider limit. */
export const MAX_AUDIO_BYTES = 24_000_000;

/** Maximum accepted JSON body for the optional clean-up route. */
export const MAX_CLEAN_TEXT_CHARS = 200_000;

/** Shortest text the clean-up endpoint will accept (matches the schema). */
export const MIN_CLEAN_TEXT_CHARS = 20;

/** Maximum outline/context text accepted alongside a clean-up section. */
export const MAX_CLEAN_OUTLINE_CHARS = 40_000;

/** Maximum length for user-specific additive instructions in the clean-up prompt. */
export const MAX_CLEAN_PROMPT_CHARS = 12_000;

/** Sample rate used by the browser conversion profile. */
export const TARGET_SAMPLE_RATE = 16_000;

/** Default audio profile. See ADR-007 for the benchmark that selected it. */
export const DEFAULT_AUDIO_PROFILE = {
  format: 'mp3',
  sampleRate: TARGET_SAMPLE_RATE,
  channels: 1,
  bitrateKbps: 48,
} as const;

/** Default chunking profile proven live against both providers (Phase 0). */
export const DEFAULT_CHUNK_SECONDS = 15 * 60;
export const MIN_CHUNK_SECONDS = 60;
export const MAX_CHUNK_SECONDS = 20 * 60;
export const DEFAULT_OVERLAP_SECONDS = 8;
export const MAX_OVERLAP_SECONDS = 30;

/** Source recordings are limited to two hours. */
export const MAX_SOURCE_DURATION_SECONDS = 120 * 60;

/**
 * MIME types the Worker accepts as raw audio uploads. The browser always
 * converts to MP3 first; the rest are accepted for direct/advanced use.
 */
export const ACCEPTED_AUDIO_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
] as const;

export const AUDIO_FILE_EXTENSIONS: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

/** Source container types the browser can ingest before conversion. */
export const SUPPORTED_SOURCE_EXTENSIONS = [
  '.mp3',
  '.m4a',
  '.aac',
  '.wav',
  '.flac',
  '.ogg',
  '.oga',
  '.opus',
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.mkv',
] as const;

/** Capability metadata safe to render in the UI. */
export interface ProviderCapabilities {
  id: ProviderId;
  label: string;
  /** Whether the provider returns segment timestamps usable for SRT. */
  timestamps: boolean;
  /** One-line description shown next to the provider selector. */
  description: string;
}

export const PROVIDER_CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  cohere: {
    id: 'cohere',
    label: 'Cohere Arabic',
    timestamps: false,
    description:
      'Arabic-first, multidialectal, handles Arabic-English code-switching. No timestamps.',
  },
  groq: {
    id: 'groq',
    label: 'Groq Whisper',
    timestamps: true,
    description: 'Whisper Large v3 backup with segment timestamps (required for SRT export).',
  },
};

/** Audio profiles exposed in settings. */
export const AUDIO_PROFILES = ['mp3-48', 'mp3-64', 'flac-16k'] as const;
export type AudioProfileId = (typeof AUDIO_PROFILES)[number];

export interface AudioProfile {
  id: AudioProfileId;
  label: string;
  format: 'mp3' | 'flac';
  sampleRate: number;
  channels: number;
  bitrateKbps: number | null;
  mimeType: string;
}

export const AUDIO_PROFILE_DEFINITIONS: Record<AudioProfileId, AudioProfile> = {
  'mp3-48': {
    id: 'mp3-48',
    label: 'MP3 48 kbps (recommended)',
    format: 'mp3',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: 48,
    mimeType: 'audio/mpeg',
  },
  'mp3-64': {
    id: 'mp3-64',
    label: 'MP3 64 kbps (benchmark)',
    format: 'mp3',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: 64,
    mimeType: 'audio/mpeg',
  },
  'flac-16k': {
    id: 'flac-16k',
    label: 'FLAC 16 kHz lossless (benchmark)',
    format: 'flac',
    sampleRate: 16_000,
    channels: 1,
    bitrateKbps: null,
    mimeType: 'audio/flac',
  },
};

export const LANGUAGE_OPTIONS = [
  { value: 'ar', label: 'Arabic (default)' },
  { value: 'en', label: 'English' },
] as const;

export type LanguageCode = (typeof LANGUAGE_OPTIONS)[number]['value'];

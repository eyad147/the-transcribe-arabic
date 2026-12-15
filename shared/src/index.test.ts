import { describe, expect, it } from 'vitest';
import {
  cleanRequestSchema,
  createOpaqueId,
  describeError,
  extensionForMime,
  formatBytes,
  isAcceptedAudioMime,
  isRetryableError,
  isValidOpaqueId,
  normalizeMimeType,
  parseLanguage,
  sanitizeFilename,
  authSessionSchema,
  DEFAULT_AI_SYSTEM_PROMPT,
  MAX_CLEAN_PROMPT_CHARS,
} from './index';

describe('opaque ids', () => {
  it('accepts the generated ids', () => {
    const id = createOpaqueId('chunk');
    expect(id).toMatch(/^chunk_[0-9a-f]{32}$/);
    expect(isValidOpaqueId(id)).toBe(true);
  });

  it('rejects path traversal, short, and oversized ids', () => {
    expect(isValidOpaqueId('../etc/passwd')).toBe(false);
    expect(isValidOpaqueId('short')).toBe(false);
    expect(isValidOpaqueId('a'.repeat(65))).toBe(false);
    expect(isValidOpaqueId('valid_ID-123456')).toBe(true);
  });
});

describe('filename sanitisation', () => {
  it('strips directories and unsafe characters', () => {
    expect(sanitizeFilename('..\\windows\\chunk 01 (final).mp3', 'audio/mpeg')).toBe(
      'chunk-01-final.mp3',
    );
  });

  it('falls back to a stable name and correct extension', () => {
    expect(sanitizeFilename(null, 'audio/flac')).toBe('chunk.flac');
    expect(sanitizeFilename('lecture', 'audio/ogg')).toBe('lecture.ogg');
    expect(sanitizeFilename('خامسة.mp3', 'audio/mpeg')).toBe('chunk.mp3');
  });

  it('caps the name length', () => {
    const name = sanitizeFilename(`${'a'.repeat(200)}.mp3`, 'audio/mpeg');
    expect(name.length).toBeLessThanOrEqual(80);
  });
});

describe('mime handling', () => {
  it('normalises parameters and casing', () => {
    expect(normalizeMimeType('Audio/MPEG; codecs=mp3')).toBe('audio/mpeg');
    expect(normalizeMimeType(null)).toBe('');
  });

  it('accepts only the allow-list', () => {
    expect(isAcceptedAudioMime('audio/mpeg')).toBe(true);
    expect(isAcceptedAudioMime('audio/x-wav')).toBe(true);
    expect(isAcceptedAudioMime('video/mp4')).toBe(false);
    expect(isAcceptedAudioMime('audio/mpeg; charset=utf-8')).toBe(false);
  });

  it('maps mime types to extensions', () => {
    expect(extensionForMime('audio/mpeg')).toBe('mp3');
    expect(extensionForMime('audio/x-flac')).toBe('flac');
    expect(extensionForMime('application/octet-stream')).toBe('mp3');
  });
});

describe('language and formatting helpers', () => {
  it('defaults to Arabic', () => {
    expect(parseLanguage(null)).toBe('ar');
    expect(parseLanguage('EN')).toBe('en');
    expect(parseLanguage('fr')).toBe('ar');
  });

  it('formats bytes for humans', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB');
  });
});

describe('error policy', () => {
  it('retries only transient provider failures', () => {
    expect(isRetryableError('provider_rate_limited')).toBe(true);
    expect(isRetryableError('provider_timeout')).toBe(true);
    expect(isRetryableError('provider_bad_request')).toBe(false);
    expect(isRetryableError('audio_too_large')).toBe(false);
    expect(isRetryableError('unauthorized')).toBe(false);
  });

  it('prefers explicit messages', () => {
    expect(describeError({ code: 'not_found' })).toContain('not found');
    expect(describeError({ code: 'not_found', message: 'custom' })).toBe('custom');
  });
});

describe('request schemas', () => {
  it('validates sessions', () => {
    expect(authSessionSchema.safeParse({ password: 'x' }).success).toBe(true);
    expect(authSessionSchema.safeParse({ password: '' }).success).toBe(false);
    expect(authSessionSchema.safeParse({}).success).toBe(false);
  });

  it('validates clean-up payloads', () => {
    const cleanPrompt = 'تعليمات تنسيق تجريبية';
    const text = 'a'.repeat(40);
    const accepts = (payload: Record<string, unknown>): boolean =>
      cleanRequestSchema.safeParse(payload).success;

    expect(accepts({ text, cleanPrompt })).toBe(true);
    expect(accepts({ text: 'short', cleanPrompt })).toBe(false);
    expect(accepts({ text, context: 'x'.repeat(2001), cleanPrompt })).toBe(false);
    expect(
      accepts({
        text,
        cleanPrompt,
        phase: 'section',
        outline: '## المقدمة',
        sectionIndex: 2,
        sectionCount: 5,
      }),
    ).toBe(true);
    expect(accepts({ text, cleanPrompt, phase: 'raw' })).toBe(true);
    expect(accepts({ text, cleanPrompt: 'x'.repeat(MAX_CLEAN_PROMPT_CHARS) })).toBe(true);
    expect(accepts({ text, cleanPrompt: 'x'.repeat(MAX_CLEAN_PROMPT_CHARS + 1) })).toBe(false);
    expect(accepts({ text, phase: 'unknown', cleanPrompt })).toBe(false);
    expect(accepts({ text, outline: 'x'.repeat(40_001), cleanPrompt })).toBe(false);
    expect(accepts({ text, sectionIndex: 0, cleanPrompt })).toBe(false);
  });

  it('requires the system prompt and trims surrounding whitespace', () => {
    const text = 'a'.repeat(40);
    // The Settings prompt is the only system instruction, so it is mandatory.
    expect(cleanRequestSchema.safeParse({ text }).success).toBe(false);
    expect(cleanRequestSchema.safeParse({ text, cleanPrompt: '' }).success).toBe(false);
    expect(cleanRequestSchema.safeParse({ text, cleanPrompt: '   \n\t ' }).success).toBe(false);

    const parsed = cleanRequestSchema.safeParse({ text, cleanPrompt: '  تعليمات  ' });
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.cleanPrompt : null).toBe('تعليمات');

    // Trailing/leading whitespace is trimmed before the length cap is applied.
    const padded = cleanRequestSchema.safeParse({
      text,
      cleanPrompt: `  ${'x'.repeat(MAX_CLEAN_PROMPT_CHARS)}  `,
    });
    expect(padded.success).toBe(true);
  });

  it('ships a default system prompt that fits the schema', () => {
    expect(DEFAULT_AI_SYSTEM_PROMPT.trim().length).toBeGreaterThan(0);
    expect(DEFAULT_AI_SYSTEM_PROMPT.length).toBeLessThanOrEqual(MAX_CLEAN_PROMPT_CHARS);
    expect(DEFAULT_AI_SYSTEM_PROMPT.endsWith('---')).toBe(true);
    expect(
      cleanRequestSchema.safeParse({ text: 'a'.repeat(40), cleanPrompt: DEFAULT_AI_SYSTEM_PROMPT })
        .success,
    ).toBe(true);
  });
});

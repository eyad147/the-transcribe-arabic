import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_SYSTEM_PROMPT,
  MAX_CLEAN_PROMPT_CHARS,
  MAX_CHUNK_SECONDS,
  MAX_OVERLAP_SECONDS,
  MIN_CHUNK_SECONDS,
} from '@alt/shared';
import { DEFAULT_SETTINGS, type AppSettings } from '../jobs/types';
import { mergeSettings } from './settings';

describe('mergeSettings', () => {
  it('returns fallback settings when stored value is not a record', () => {
    expect(mergeSettings(null)).toEqual({ ...DEFAULT_SETTINGS });
    expect(mergeSettings('nope')).toEqual({ ...DEFAULT_SETTINGS });
  });

  it('keeps fallback values for malformed numeric fields', () => {
    const merged = mergeSettings({
      chunkSeconds: '900',
      overlapSeconds: null,
      apiBaseUrl: '   ',
    });
    expect(merged.chunkSeconds).toBe(DEFAULT_SETTINGS.chunkSeconds);
    expect(merged.overlapSeconds).toBe(DEFAULT_SETTINGS.overlapSeconds);

    expect(mergeSettings({ chunkSeconds: Number.NaN }).chunkSeconds).toBe(
      DEFAULT_SETTINGS.chunkSeconds,
    );
    expect(mergeSettings({ overlapSeconds: Number.POSITIVE_INFINITY }).overlapSeconds).toBe(
      DEFAULT_SETTINGS.overlapSeconds,
    );
  });

  it('clamps chunk seconds into the shared allowed range', () => {
    expect(mergeSettings({ chunkSeconds: MIN_CHUNK_SECONDS - 30 }).chunkSeconds).toBe(
      MIN_CHUNK_SECONDS,
    );
    expect(mergeSettings({ chunkSeconds: MAX_CHUNK_SECONDS + 600 }).chunkSeconds).toBe(
      MAX_CHUNK_SECONDS,
    );
    expect(mergeSettings({ chunkSeconds: 900 }).chunkSeconds).toBe(900);
  });

  it('clamps overlap seconds to the shared maximum', () => {
    expect(mergeSettings({ overlapSeconds: MAX_OVERLAP_SECONDS + 10 }).overlapSeconds).toBe(
      MAX_OVERLAP_SECONDS,
    );
    expect(mergeSettings({ overlapSeconds: 45 }).overlapSeconds).toBe(30);
  });

  it('adjusts overlap so it stays smaller than the clamped chunk length', () => {
    const merged = mergeSettings({
      chunkSeconds: MAX_CHUNK_SECONDS,
      overlapSeconds: MAX_CHUNK_SECONDS,
    });
    expect(merged.chunkSeconds).toBe(MAX_CHUNK_SECONDS);
    expect(merged.overlapSeconds).toBeLessThan(merged.chunkSeconds);
    expect(merged.overlapSeconds).toBe(MAX_OVERLAP_SECONDS);
  });

  it('keeps a valid stored overlap smaller than the chunk', () => {
    const merged = mergeSettings({ chunkSeconds: 900, overlapSeconds: 8 });
    expect(merged.chunkSeconds).toBe(900);
    expect(merged.overlapSeconds).toBe(8);
    expect(merged.overlapSeconds).toBeLessThan(merged.chunkSeconds);
  });

  it('keeps a valid custom system prompt, trimmed and bounded; blank values fall back', () => {
    expect(mergeSettings({ cleanPrompt: '  استخدم نثرًا هادئًا.  ' }).cleanPrompt).toBe(
      'استخدم نثرًا هادئًا.',
    );
    expect(
      mergeSettings({ cleanPrompt: 'x'.repeat(MAX_CLEAN_PROMPT_CHARS + 1000) }).cleanPrompt,
    ).toHaveLength(MAX_CLEAN_PROMPT_CHARS);
    expect(mergeSettings({ cleanPrompt: '' }).cleanPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(mergeSettings({ cleanPrompt: '   ' }).cleanPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(mergeSettings({ cleanPrompt: null }).cleanPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(mergeSettings({ cleanPrompt: 12 }).cleanPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
    expect(mergeSettings({}).cleanPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
  });

  it('preserves valid stored settings and ignores unknown fields', () => {
    const merged = mergeSettings({
      apiBaseUrl: 'https://example.workers.dev',
      chunkSeconds: 1200,
      overlapSeconds: 30,
      audioProfile: 'mp3-64',
      language: 'en',
      provider: 'groq',
      keepSourceCopy: false,
      direction: 'rtl',
      someUnknownField: 'ignored',
    });
    const expected: AppSettings = {
      apiBaseUrl: 'https://example.workers.dev',
      chunkSeconds: 1200,
      overlapSeconds: 30,
      audioProfile: 'mp3-64',
      language: 'en',
      provider: 'groq',
      cleanPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      keepSourceCopy: false,
      direction: 'rtl',
    };
    expect(merged).toEqual(expected);
  });

  it('keeps valid settings untouched', () => {
    const merged = mergeSettings({
      chunkSeconds: 900,
      overlapSeconds: 8,
      audioProfile: 'flac-16k',
      language: 'ar',
      provider: 'cohere',
      keepSourceCopy: true,
      direction: 'auto',
    });
    expect(merged).toEqual({
      ...DEFAULT_SETTINGS,
      chunkSeconds: 900,
      overlapSeconds: 8,
      audioProfile: 'flac-16k',
      language: 'ar',
      provider: 'cohere',
      keepSourceCopy: true,
      direction: 'auto',
    });
  });
});

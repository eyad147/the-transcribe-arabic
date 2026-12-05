import { describe, expect, it } from 'vitest';
import {
  COHERE_MODEL,
  GROQ_MODEL,
  ProviderResponseError,
  languageField,
  mapUpstreamFailure,
  parseCohereResponse,
  parseGroqResponse,
  parseRetryAfter,
  providerConfig,
  shouldRetryWithFixedLength,
} from './providers';

describe('provider configuration', () => {
  it('is null without an API key', () => {
    expect(providerConfig('cohere', {})).toBeNull();
    expect(providerConfig('groq', {})).toBeNull();
  });

  it('pins the documented endpoints and models', () => {
    const cohere = providerConfig('cohere', { COHERE_API_KEY: 'k' });
    expect(cohere?.upstreamUrl).toBe('https://api.cohere.com/v2/audio/transcriptions');
    expect(cohere?.model).toBe(COHERE_MODEL);
    expect(cohere?.fields).toEqual([
      ['model', COHERE_MODEL],
      ['language', 'ar'],
    ]);
    expect(cohere?.timestamps).toBe(false);

    const groq = providerConfig('groq', { GROQ_API_KEY: 'k' });
    expect(groq?.upstreamUrl).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(groq?.model).toBe(GROQ_MODEL);
    expect(groq?.timestamps).toBe(true);
    expect(groq?.fields).toContainEqual(['response_format', 'verbose_json']);
  });

  it('ignores upstream overrides unless explicitly enabled for development', () => {
    const env = { GROQ_API_KEY: 'k', GROQ_BASE_URL: 'http://127.0.0.1:9999/mock' };
    expect(providerConfig('groq', env)?.upstreamUrl).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions',
    );
    expect(providerConfig('groq', { ...env, ALLOW_DEV_UPSTREAM: '1' })?.upstreamUrl).toBe(
      'http://127.0.0.1:9999/mock',
    );
  });

  it('inserts the language field before the file part', () => {
    const config = providerConfig('groq', { GROQ_API_KEY: 'k' });
    const fields = languageField(config!, 'en');
    expect(fields[0]).toEqual(['model', GROQ_MODEL]);
    expect(fields[1]).toEqual(['language', 'en']);
    expect(fields.findIndex(([name]) => name === 'language')).toBeLessThan(10);
  });
});

describe('response parsing', () => {
  it('parses Cohere text', () => {
    expect(parseCohereResponse({ text: 'مرحبا' })).toEqual({ text: 'مرحبا' });
  });

  it('rejects Cohere responses without text', () => {
    expect(() => parseCohereResponse({})).toThrow(ProviderResponseError);
    expect(() => parseCohereResponse({ text: 42 })).toThrow(ProviderResponseError);
  });

  it('parses Groq segments and drops invalid ones', () => {
    const parsed = parseGroqResponse({
      text: 'المحاضرة الأولى',
      language: 'ar',
      segments: [
        { start: 0, end: 2.5, text: 'المحاضرة' },
        { start: 2.5, end: 1, text: 'invalid' },
        { start: 'x', end: 4, text: 'invalid' },
        { start: 3, end: 6, text: 'الأولى' },
      ],
    });
    expect(parsed.segments).toEqual([
      { start: 0, end: 2.5, text: 'المحاضرة' },
      { start: 3, end: 6, text: 'الأولى' },
    ]);
    expect(parsed.language).toBe('ar');
  });

  it('omits segments when none are usable', () => {
    expect(parseGroqResponse({ text: 'x', segments: [] }).segments).toBeUndefined();
  });
});

describe('upstream error mapping', () => {
  it('maps auth failures', () => {
    expect(mapUpstreamFailure(401, null).code).toBe('provider_auth_failed');
    expect(mapUpstreamFailure(403, null).code).toBe('provider_auth_failed');
  });

  it('maps rate limits and preserves retry-after', () => {
    const mapped = mapUpstreamFailure(429, '12');
    expect(mapped).toEqual({ code: 'provider_rate_limited', status: 429, retryAfterSeconds: 12 });
  });

  it('maps server errors and timeouts', () => {
    expect(mapUpstreamFailure(500, null).code).toBe('provider_unavailable');
    expect(mapUpstreamFailure(408, null).code).toBe('provider_timeout');
  });

  it('maps bad requests including oversized files', () => {
    expect(mapUpstreamFailure(400, null).code).toBe('provider_bad_request');
    expect(mapUpstreamFailure(415, null).code).toBe('provider_bad_request');
    expect(mapUpstreamFailure(413, null).code).toBe('audio_too_large');
  });

  it('parses Retry-After in seconds and HTTP dates', () => {
    expect(parseRetryAfter('30')).toBe(30);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('not-a-date')).toBeUndefined();
    const future = new Date(Date.now() + 30_000).toUTCString();
    const parsed = parseRetryAfter(future);
    expect(parsed).toBeGreaterThan(20);
    expect(parsed).toBeLessThanOrEqual(30);
  });

  it('only retries fixed-length on 411', () => {
    expect(shouldRetryWithFixedLength(411)).toBe(true);
    expect(shouldRetryWithFixedLength(413)).toBe(false);
    expect(shouldRetryWithFixedLength(500)).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, normalizeBaseUrl } from './client';

function client(fetchImpl: typeof fetch, token: string | null = 'token-value-1234567890') {
  return new ApiClient({
    baseUrl: 'https://worker.test/',
    fetchImpl,
    getToken: () => token,
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('API client', () => {
  it('normalises the base URL', () => {
    expect(normalizeBaseUrl(' https://x.test/base/ ')).toBe('https://x.test/base');
  });

  it('posts the password and returns a session', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: true, token: 'abc', expiresAt: 123 }),
    ) as unknown as typeof fetch;
    const result = await client(fetchImpl).login('secret');
    expect(result.token).toBe('abc');
    const init = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    expect(init?.[0]).toBe('https://worker.test/api/auth/session');
    expect(JSON.parse(String(init?.[1].body))).toEqual({ password: 'secret' });
    expect((init?.[1].headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('sends the raw-audio contract headers', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        provider: 'cohere',
        model: 'm',
        text: 'نص',
        meta: { requestBytes: 3, elapsedMs: 1, attempts: 1, buffered: false },
        requestId: 'req_1',
      }),
    ) as unknown as typeof fetch;
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });
    const result = await client(fetchImpl).transcribe({
      provider: 'cohere',
      blob,
      filename: 'chunk-0001.mp3',
      jobId: 'job_0123456789abcdef',
      chunkId: 'job_0123456789abcdef-0',
      idempotencyKey: 'att_0123456789abcdef',
      language: 'ar',
    });
    expect(result.text).toBe('نص');
    const init = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    const headers = new Headers(init?.[1].headers);
    expect(init?.[0]).toBe('https://worker.test/api/transcribe/cohere');
    expect(headers.get('authorization')).toBe('Bearer token-value-1234567890');
    expect(headers.get('x-job-id')).toBe('job_0123456789abcdef');
    expect(headers.get('x-chunk-id')).toBe('job_0123456789abcdef-0');
    expect(headers.get('x-idempotency-key')).toBe('att_0123456789abcdef');
    expect(headers.get('x-audio-filename')).toBe('chunk-0001.mp3');
    expect(headers.get('x-language')).toBe('ar');
    expect(init?.[1].body).toBe(blob);
  });

  it('maps structured errors and retry metadata', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          error: {
            code: 'provider_rate_limited',
            message: 'slow down',
            retryAfterSeconds: 7,
            requestId: 'req_9',
          },
        },
        429,
      ),
    ) as unknown as typeof fetch;
    const error = await client(fetchImpl)
      .capabilities()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.code).toBe('provider_rate_limited');
    expect(apiError.retryAfterSeconds).toBe(7);
    expect(apiError.requestId).toBe('req_9');
  });

  it('calls /api/capabilities with a bearer token', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        version: '0.1.0',
        providers: [],
        cleanup: { configured: false },
        limits: { maxAudioBytes: 24000000, maxCleanTextChars: 200000 },
      }),
    ) as unknown as typeof fetch;
    await client(fetchImpl).capabilities();
    const init = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    expect(init?.[0]).toBe('https://worker.test/api/capabilities');
    expect(init?.[1].method).toBe('GET');
    expect(new Headers(init?.[1].headers).get('authorization')).toBe(
      'Bearer token-value-1234567890',
    );
  });

  it('requires a token before calling protected routes', async () => {
    const fetchImpl = vi.fn();
    const error = await client(fetchImpl as unknown as typeof fetch, null)
      .capabilities()
      .catch((caught: unknown) => caught);
    expect((error as ApiError).code).toBe('unauthorized');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('signs the user out on 401', async () => {
    const onUnauthorized = vi.fn();
    const api = new ApiClient({
      baseUrl: 'https://worker.test',
      fetchImpl: (async () =>
        jsonResponse(
          { ok: false, error: { code: 'unauthorized' } },
          401,
        )) as unknown as typeof fetch,
      getToken: () => 'token-value-1234567890',
      onUnauthorized,
    });
    await expect(api.capabilities()).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it('does not treat a refused connection as a possible provider charge', async () => {
    const api = client((async () => {
      throw new TypeError('connection reset');
    }) as unknown as typeof fetch);
    const error = (await api
      .transcribe({
        provider: 'groq',
        blob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }),
        filename: 'a.mp3',
        jobId: 'job_0123456789abcdef',
        chunkId: 'chunk_0123456789abcdef',
        idempotencyKey: 'att_0123456789abcdef',
        language: 'ar',
      })
      .catch((caught: unknown) => caught)) as ApiError;
    expect(error.code).toBe('provider_network_error');
    expect(error.possiblyProcessed).toBe(false);
  });

  it('marks an interrupted upload as possibly processed', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      await new Promise<never>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
        else
          signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
      });
      throw new Error('unreachable');
    }) as unknown as typeof fetch;
    const error = (await client(fetchImpl)
      .transcribe({
        provider: 'cohere',
        blob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }),
        filename: 'a.mp3',
        jobId: 'job_0123456789abcdef',
        chunkId: 'chunk_0123456789abcdef',
        idempotencyKey: 'att_0123456789abcdef',
        language: 'ar',
        signal: controller.signal,
      })
      .catch((caught: unknown) => caught)) as ApiError;
    expect(error.code).toBe('provider_timeout');
    expect(error.possiblyProcessed).toBe(true);
  });

  it('marks a Worker-side upstream timeout as a possible provider charge', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { ok: false, error: { code: 'provider_timeout', message: 'The provider timed out.' } },
        504,
      ),
    ) as unknown as typeof fetch;
    const error = (await client(fetchImpl)
      .transcribe({
        provider: 'cohere',
        blob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }),
        filename: 'a.mp3',
        jobId: 'job_0123456789abcdef',
        chunkId: 'job_0123456789abcdef-0',
        idempotencyKey: 'att_0123456789abcdef',
        language: 'ar',
      })
      .catch((caught: unknown) => caught)) as ApiError;
    expect(error.code).toBe('provider_timeout');
    expect(error.possiblyProcessed).toBe(true);
  });

  it('calls /api/health without authentication', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        service: 'arabic-lecture-transcriber',
        version: '0.1.0',
        time: '2026-12-06T00:00:00.000Z',
      }),
    ) as unknown as typeof fetch;
    const result = await client(fetchImpl).health();
    expect(result.ok).toBe(true);
    const init = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    expect(init?.[0]).toBe('https://worker.test/api/health');
    expect(init?.[1].method).toBe('GET');
    expect(new Headers(init?.[1].headers).has('authorization')).toBe(false);
  });

  it('posts clean-up payloads with auth', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        model: 'gemini-3.5-flash-lite',
        text: 'نظيف',
        meta: { inputChars: 10, outputChars: 5, elapsedMs: 1, truncated: false },
        requestId: 'req_2',
      }),
    ) as unknown as typeof fetch;
    const result = await client(fetchImpl).clean({
      text: 'نص طويل بما يكفي للتنظيف',
      phase: 'section',
      cleanPrompt: 'تعليمات تجريبية للنظام',
      outline: '## المخطط',
      sectionIndex: 1,
      sectionCount: 2,
    });
    expect(result.text).toBe('نظيف');
    const init = (fetchImpl as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock
      .calls[0];
    expect(JSON.parse(String(init?.[1].body))).toEqual({
      text: 'نص طويل بما يكفي للتنظيف',
      phase: 'section',
      cleanPrompt: 'تعليمات تجريبية للنظام',
      outline: '## المخطط',
      sectionIndex: 1,
      sectionCount: 2,
    });
  });
});

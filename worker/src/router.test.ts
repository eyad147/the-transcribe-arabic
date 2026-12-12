import { describe, expect, it, vi } from 'vitest';
import type {
  ApiErrorResponse,
  AuthSessionSuccessResponse,
  CapabilitiesResponse,
  CleanSuccessResponse,
  TranscribeSuccessResponse,
} from '@alt/shared';
import type { Env } from './env';
import { handleRequest } from './router';

const BASE = 'https://worker.test';
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5]);

const ENV: Env = {
  APP_PASSWORD: 'correct horse battery staple',
  SESSION_SIGNING_SECRET: 'unit-test-signing-secret-1234567890',
  COHERE_API_KEY: 'test-cohere-key',
  GROQ_API_KEY: 'test-groq-key',
  GEMINI_API_KEY: 'test-gemini-key',
};

function jsonRequest(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function login(env: Env = ENV): Promise<string> {
  const response = await handleRequest(
    jsonRequest('/api/auth/session', { password: env.APP_PASSWORD }),
    env,
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as AuthSessionSuccessResponse;
  return body.token;
}

function audioRequest(
  token: string,
  path = '/api/transcribe/cohere',
  overrides: Record<string, string> = {},
): Request {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'audio/mpeg',
      'x-job-id': 'job_0123456789abcdef',
      'x-chunk-id': 'chunk_0123456789abcdef',
      'x-idempotency-key': 'attempt_0123456789abcdef',
      'x-audio-filename': 'chunk-0001.mp3',
      ...overrides,
    },
    body: AUDIO,
  });
}

async function readBodyText(init: RequestInit): Promise<string> {
  const body = init.body;
  if (!(body instanceof ReadableStream)) return '';
  return new Response(body as ReadableStream<Uint8Array>).text();
}

describe('routing and CORS', () => {
  it('serves health without auth', async () => {
    const response = await handleRequest(new Request(`${BASE}/api/health`), ENV);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; service: string; version: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('arabic-lecture-transcriber');
    expect(body.version).toMatch(/\d+\.\d+\.\d+/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns a stable not-found payload', async () => {
    const response = await handleRequest(new Request(`${BASE}/api/nope`), ENV);
    expect(response.status).toBe(404);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('not_found');
    expect(body.error.requestId).toMatch(/^req_/);
  });

  it('rejects wrong methods with Allow', async () => {
    const response = await handleRequest(
      new Request(`${BASE}/api/health`, { method: 'POST' }),
      ENV,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it('answers preflight for allowed origins only', async () => {
    const allowed = await handleRequest(
      new Request(`${BASE}/api/transcribe/cohere`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:5173' },
      }),
      ENV,
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(allowed.headers.get('access-control-allow-headers')).toContain('x-idempotency-key');

    const denied = await handleRequest(
      new Request(`${BASE}/api/health`, {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example' },
      }),
      ENV,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('allows the configured production origin only', async () => {
    const env = { ...ENV, ALLOWED_ORIGINS: 'https://eyad147.github.io' };
    const ok = await handleRequest(
      new Request(`${BASE}/api/health`, { headers: { origin: 'https://eyad147.github.io' } }),
      env,
    );
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://eyad147.github.io');
    const bad = await handleRequest(
      new Request(`${BASE}/api/health`, { headers: { origin: 'https://eyad147.github.io.evil' } }),
      env,
    );
    expect(bad.status).toBe(403);
  });

  it('answers OPTIONS preflight for the GitHub Pages production origin', async () => {
    const env = { ...ENV, ALLOWED_ORIGINS: 'https://eyad147.github.io' };
    const response = await handleRequest(
      new Request(`${BASE}/api/capabilities`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://eyad147.github.io',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'authorization',
        },
      }),
      env,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://eyad147.github.io');
    expect(response.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(response.headers.get('access-control-max-age')).toBe('600');
  });

  it('serves public health to the GitHub Pages production origin without auth', async () => {
    const env = { ...ENV, ALLOWED_ORIGINS: 'https://eyad147.github.io' };
    const response = await handleRequest(
      new Request(`${BASE}/api/health`, { headers: { origin: 'https://eyad147.github.io' } }),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://eyad147.github.io');
    expect(((await response.json()) as { ok: boolean }).ok).toBe(true);
  });
});

describe('authentication', () => {
  it('rejects missing and invalid sessions', async () => {
    const missing = await handleRequest(new Request(`${BASE}/api/capabilities`), ENV);
    expect(missing.status).toBe(401);

    const invalid = await handleRequest(
      new Request(`${BASE}/api/capabilities`, {
        headers: { authorization: 'Bearer not-a-real-token' },
      }),
      ENV,
    );
    expect(invalid.status).toBe(401);
  });

  it('rejects a wrong password without leaking which part failed', async () => {
    const response = await handleRequest(
      jsonRequest('/api/auth/session', { password: 'wrong password' }),
      ENV,
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('unauthorized');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('issues a token that unlocks capabilities', async () => {
    const token = await login();
    expect(token.split('.')).toHaveLength(3);

    const response = await handleRequest(
      new Request(`${BASE}/api/capabilities`, { headers: { authorization: `Bearer ${token}` } }),
      ENV,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as CapabilitiesResponse;
    expect(body.providers.find((provider) => provider.id === 'cohere')?.configured).toBe(true);
    expect(body.providers.find((provider) => provider.id === 'groq')?.timestamps).toBe(true);
    expect(body.cleanup.configured).toBe(true);
    expect(body.limits.maxAudioBytes).toBe(24_000_000);
  });

  it('returns authenticated capabilities with CORS for the production origin', async () => {
    const token = await login();
    const env = { ...ENV, ALLOWED_ORIGINS: 'https://eyad147.github.io' };
    const response = await handleRequest(
      new Request(`${BASE}/api/capabilities`, {
        headers: { authorization: `Bearer ${token}`, origin: 'https://eyad147.github.io' },
      }),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://eyad147.github.io');
    expect(((await response.json()) as CapabilitiesResponse).ok).toBe(true);
  });

  it('reports providers as unconfigured when keys are absent', async () => {
    const env: Env = { APP_PASSWORD: 'pw', SESSION_SIGNING_SECRET: ENV.SESSION_SIGNING_SECRET };
    const token = await login(env);
    const response = await handleRequest(
      new Request(`${BASE}/api/capabilities`, { headers: { authorization: `Bearer ${token}` } }),
      env,
    );
    const body = (await response.json()) as CapabilitiesResponse;
    expect(body.providers.every((provider) => !provider.configured)).toBe(true);
    expect(body.cleanup.configured).toBe(false);
  });

  it('fails closed when auth is not configured', async () => {
    const response = await handleRequest(jsonRequest('/api/auth/session', { password: 'x' }), {
      SESSION_SIGNING_SECRET: 's',
    });
    expect(response.status).toBe(503);
  });

  it('honours a rate limiter binding', async () => {
    const env: Env = {
      ...ENV,
      LOGIN_RATE_LIMITER: { limit: async () => ({ success: false }) },
    };
    const response = await handleRequest(jsonRequest('/api/auth/session', { password: 'x' }), env);
    expect(response.status).toBe(429);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('rate_limited');
  });
});

describe('transcription route', () => {
  it('validates media type, size, and identifiers before calling upstream', async () => {
    const token = await login();
    const fetchImpl = vi.fn();

    const wrongType = await handleRequest(
      audioRequest(token, '/api/transcribe/cohere', { 'content-type': 'video/mp4' }),
      ENV,
      { fetchImpl },
    );
    expect(wrongType.status).toBe(415);

    const oversized = await handleRequest(
      audioRequest(token, '/api/transcribe/cohere', { 'content-length': '24000001' }),
      ENV,
      { fetchImpl },
    );
    expect(oversized.status).toBe(413);

    const badJob = await handleRequest(
      audioRequest(token, '/api/transcribe/cohere', { 'x-job-id': '../bad' }),
      ENV,
      { fetchImpl },
    );
    expect(badJob.status).toBe(400);
    const body = (await badJob.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('invalid_job_id');

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an empty audio body with empty_body before calling upstream', async () => {
    const token = await login();
    const fetchImpl = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const request = new Request(`${BASE}/api/transcribe/cohere`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/mpeg',
        'x-job-id': 'job_0123456789abcdef',
        'x-chunk-id': 'chunk_0123456789abcdef',
        'x-idempotency-key': 'attempt_0123456789abcdef',
        'x-audio-filename': 'chunk-0001.mp3',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    const response = await handleRequest(request, ENV, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('empty_body');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('requires a configured provider key', async () => {
    const token = await login();
    const response = await handleRequest(
      audioRequest(token),
      { ...ENV, COHERE_API_KEY: undefined },
      { fetchImpl: vi.fn() },
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('provider_not_configured');
  });

  it('streams a multipart envelope and normalises the response', async () => {
    const token = await login();
    let capturedUrl = '';
    let capturedBody = '';
    let capturedHeaders: Record<string, string> = {};
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = await readBodyText(init ?? {});
      expect(init?.headers).toBeTruthy();
      expect((init?.headers as Record<string, string>).authorization).toBe(
        'Bearer test-cohere-key',
      );
      return new Response(JSON.stringify({ text: 'مرحبا بكم في المحاضرة' }), { status: 200 });
    });

    const response = await handleRequest(audioRequest(token), ENV, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as TranscribeSuccessResponse;
    expect(body.ok).toBe(true);
    expect(body.text).toBe('مرحبا بكم في المحاضرة');
    expect(body.model).toBe('cohere-transcribe-arabic-07-2026');
    expect(body.meta.requestBytes).toBe(AUDIO.byteLength);
    expect(body.meta.attempts).toBe(1);
    expect(body.meta.buffered).toBe(false);

    expect(capturedUrl).toBe('https://api.cohere.com/v2/audio/transcriptions');
    expect(capturedHeaders['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(capturedBody).toContain('name="model"');
    expect(capturedBody.indexOf('name="model"')).toBeLessThan(capturedBody.indexOf('name="file"'));
    expect(capturedBody).toContain('filename="chunk-0001.mp3"');
    expect(capturedBody).toContain('Content-Type: audio/mpeg');
  });

  it('sends Groq timestamp parameters and returns segments', async () => {
    const token = await login();
    let capturedBody = '';
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBody = await readBodyText(init ?? {});
      return new Response(
        JSON.stringify({
          text: 'الدرس الأول',
          language: 'ar',
          segments: [{ start: 0, end: 4.2, text: 'الدرس الأول' }],
        }),
        { status: 200 },
      );
    });

    const response = await handleRequest(audioRequest(token, '/api/transcribe/groq'), ENV, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const body = (await response.json()) as TranscribeSuccessResponse;
    expect(body.segments).toEqual([{ start: 0, end: 4.2, text: 'الدرس الأول' }]);
    expect(capturedBody).toContain('name="response_format"');
    expect(capturedBody).toContain('verbose_json');
    expect(capturedBody).toContain('timestamp_granularities[]');
    expect(capturedBody).toContain('name="language"');
  });

  it('maps upstream failures to safe stable codes', async () => {
    const token = await login();
    const rateLimited = await handleRequest(audioRequest(token), ENV, {
      fetchImpl: vi.fn(
        async () => new Response('nope', { status: 429, headers: { 'retry-after': '9' } }),
      ) as unknown as typeof fetch,
    });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get('retry-after')).toBe('9');
    const body = (await rateLimited.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('provider_rate_limited');
    expect(body.error.retryAfterSeconds).toBe(9);
    expect(JSON.stringify(body)).not.toContain('test-cohere-key');

    const authFailed = await handleRequest(audioRequest(token), ENV, {
      fetchImpl: vi.fn(async () => new Response('', { status: 401 })) as unknown as typeof fetch,
    });
    expect(authFailed.status).toBe(502);
    expect(((await authFailed.json()) as ApiErrorResponse).error.code).toBe('provider_auth_failed');
  });

  it('falls back to a fixed-length body on 411', async () => {
    const token = await login();
    const calls: Array<{ headers: Record<string, string>; bytes: number }> = [];
    let call = 0;
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      call += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (call === 1) {
        calls.push({ headers, bytes: 0 });
        return new Response('', { status: 411 });
      }
      const body = init?.body as Uint8Array;
      calls.push({ headers, bytes: body.byteLength });
      return new Response(JSON.stringify({ text: 'تم' }), { status: 200 });
    });

    const response = await handleRequest(audioRequest(token), ENV, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as TranscribeSuccessResponse;
    expect(body.meta.attempts).toBe(2);
    expect(body.meta.buffered).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers['content-length']).toBe(String(calls[1]?.bytes));
    expect(calls[1]?.bytes).toBeGreaterThan(AUDIO.byteLength);
    expect(body.meta.requestBytes).toBe(AUDIO.byteLength);
  });

  it('does not fall back to a fixed-length body on upstream 413 responses', async () => {
    const token = await login();
    const fetchImpl = vi.fn(
      async () => new Response('too large', { status: 413 }),
    ) as unknown as typeof fetch;

    const response = await handleRequest(audioRequest(token), ENV, {
      fetchImpl,
    });
    expect(response.status).toBe(413);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('audio_too_large');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not fall back to a fixed-length body on upstream 500 responses', async () => {
    const token = await login();
    const fetchImpl = vi.fn(
      async () => new Response('upstream failure', { status: 500 }),
    ) as unknown as typeof fetch;

    const response = await handleRequest(audioRequest(token), ENV, {
      fetchImpl,
    });
    expect(response.status).toBe(503);
    const body = (await response.json()) as ApiErrorResponse;
    expect(body.error.code).toBe('provider_unavailable');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects upstream responses without text', async () => {
    const token = await login();
    const response = await handleRequest(audioRequest(token), ENV, {
      fetchImpl: vi.fn(
        async () => new Response(JSON.stringify({ result: 'x' }), { status: 200 }),
      ) as unknown as typeof fetch,
    });
    expect(response.status).toBe(502);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe(
      'provider_invalid_response',
    );
  });
});

describe('clean-up route', () => {
  it('reports disabled when no Gemini key is configured', async () => {
    const env: Env = { ...ENV, GEMINI_API_KEY: undefined };
    const token = await login(env);
    const response = await handleRequest(
      jsonRequest(
        '/api/clean',
        { text: 'a'.repeat(40), cleanPrompt: 'تعليمات تجريبية' },
        { authorization: `Bearer ${token}` },
      ),
      env,
    );
    expect(response.status).toBe(503);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('cleanup_disabled');
  });

  it('validates payloads', async () => {
    const token = await login();
    const response = await handleRequest(
      jsonRequest(
        '/api/clean',
        { text: 'too short', cleanPrompt: 'تعليمات تجريبية' },
        { authorization: `Bearer ${token}` },
      ),
      ENV,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('invalid_request');
  });

  it('sends the client prompt verbatim and the two-pass context', async () => {
    const token = await login();
    const cleanPrompt = '  تعليمات تجريبية للنظام: لا تلخّص.  ';
    let sent: { url: string; body: unknown; apiKey: unknown } | null = null;
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      sent = {
        url: String(url),
        body: JSON.parse(String(init?.body)),
        apiKey: (init?.headers as Record<string, string>)['x-goog-api-key'],
      };
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'نص منظف.' }] }, finishReason: 'STOP' }],
        }),
        { status: 200 },
      );
    });

    const response = await handleRequest(
      jsonRequest(
        '/api/clean',
        {
          text: 'نص المحاضرة '.repeat(10),
          dialect: 'Egyptian',
          phase: 'section',
          outline: '## المخطط العام',
          sectionIndex: 1,
          sectionCount: 2,
          cleanPrompt,
        },
        { authorization: `Bearer ${token}` },
      ),
      ENV,
      { cleanFetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as CleanSuccessResponse;
    expect(body.text).toBe('نص منظف.');
    expect(body.meta.truncated).toBe(false);
    expect(sent).not.toBeNull();
    const request = sent as unknown as {
      url: string;
      body: {
        systemInstruction: { parts: Array<{ text: string }> };
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      apiKey: string;
    };
    expect(request.url).toContain('gemini-3.5-flash-lite:generateContent');
    expect(request.apiKey).toBe('test-gemini-key');
    expect(request.body.systemInstruction.parts[0]?.text).toBe(cleanPrompt.trim());
    expect(request.body.systemInstruction.parts[0]?.text).not.toContain(
      'Additional user-specific preferences',
    );
    expect(request.body.systemInstruction.parts[0]?.text).not.toContain(
      'Final server-enforced constraints',
    );
    const prompt = request.body.contents[0]?.parts[0]?.text ?? '';
    expect(prompt).toContain('تلميح اللهجة');
    expect(prompt).toContain('## المخطط العام');
    expect(prompt).toContain('هذه شريحة التفريغ رقم 1 من 2');
    expect(prompt).toContain('شريحة التفريغ الخاصة بهذا المقطع فقط');
  });

  it('uses phase-specific prompts for Pass 1 and the appendices', async () => {
    const token = await login();
    const cleanPrompt = 'تعليمات تجريبية للنظام';
    const prompts: string[] = [];
    const systemPrompts: string[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction: { parts: Array<{ text: string }> };
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      systemPrompts.push(body.systemInstruction.parts[0]?.text ?? '');
      prompts.push(body.contents[0]?.parts[0]?.text ?? '');
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'نتيجة.' }] }, finishReason: 'STOP' }],
        }),
        { status: 200 },
      );
    });

    for (const phase of ['outline', 'appendices'] as const) {
      const response = await handleRequest(
        jsonRequest(
          '/api/clean',
          { text: 'نص التفريغ '.repeat(10), phase, cleanPrompt },
          { authorization: `Bearer ${token}` },
        ),
        ENV,
        { cleanFetchImpl: fetchImpl as unknown as typeof fetch },
      );
      expect(response.status).toBe(200);
    }

    expect(prompts[0]).toContain('المرحلة الأولى (Pass 1) — المخطط العام فقط');
    expect(prompts[0]).not.toContain('شريحة التفريغ الخاصة');
    expect(prompts[1]).toContain('"## المسرد"');
    expect(prompts[1]).toContain('"## قائمة المراجعة النصية"');
    expect(prompts[1]).toContain('النص المحرر الكامل');
    expect(systemPrompts).toEqual([cleanPrompt, cleanPrompt]);
  });

  it('flags truncated output and blocks safety stops', async () => {
    const token = await login();
    const truncated = await handleRequest(
      jsonRequest(
        '/api/clean',
        { text: 'ن'.repeat(60), cleanPrompt: 'تعليمات تجريبية' },
        { authorization: `Bearer ${token}` },
      ),
      ENV,
      {
        cleanFetchImpl: vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                candidates: [{ content: { parts: [{ text: 'نص' }] }, finishReason: 'MAX_TOKENS' }],
              }),
              { status: 200 },
            ),
        ) as unknown as typeof fetch,
      },
    );
    expect(((await truncated.json()) as CleanSuccessResponse).meta.truncated).toBe(true);

    const blocked = await handleRequest(
      jsonRequest(
        '/api/clean',
        { text: 'ن'.repeat(60), cleanPrompt: 'تعليمات تجريبية' },
        { authorization: `Bearer ${token}` },
      ),
      ENV,
      {
        cleanFetchImpl: vi.fn(
          async () =>
            new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), {
              status: 200,
            }),
        ) as unknown as typeof fetch,
      },
    );
    expect(blocked.status).toBe(422);
    expect(((await blocked.json()) as ApiErrorResponse).error.code).toBe('cleanup_blocked');
  });
});

describe('oversized streamed audio', () => {
  it('rejects actual body bytes above the limit without trusting Content-Length', async () => {
    const token = await login();
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      // Consume the request body like a real provider so the byte limiter runs.
      if (init?.body instanceof ReadableStream) {
        await new Response(init.body as ReadableStream<Uint8Array>)
          .arrayBuffer()
          .catch(() => new ArrayBuffer(0));
      }
      return new Response('{"text":"ok"}', { status: 200 });
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(24_000_001));
        controller.close();
      },
    });
    const request = new Request(`${BASE}/api/transcribe/cohere`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'audio/mpeg',
        'x-job-id': 'job_0123456789abcdef',
        'x-chunk-id': 'chunk_0123456789abcdef',
        'x-idempotency-key': 'attempt_0123456789abcdef',
        'x-audio-filename': 'chunk-0001.mp3',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    const response = await handleRequest(request, ENV, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(response.status).toBe(413);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('audio_too_large');
  });

  it('rejects non-integer Content-Length before reading upstream', async () => {
    const token = await login();
    const fetchImpl = vi.fn();
    const response = await handleRequest(
      audioRequest(token, '/api/transcribe/cohere', { 'content-length': 'not-a-number' }),
      ENV,
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiErrorResponse).error.code).toBe('content_length_invalid');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

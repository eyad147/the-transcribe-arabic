import { describe, expect, it } from 'vitest';
import type { Env } from './env';
import { buildCleanupSystemInstruction, handleClean } from './clean';

const TEST_CLEAN_PROMPT = 'تعليمات تجريبية للنظام';

describe('buildCleanupSystemInstruction', () => {
  it('returns the supplied prompt trimmed and otherwise untouched', () => {
    expect(buildCleanupSystemInstruction('  abc  ')).toBe('abc');
    expect(buildCleanupSystemInstruction('abc')).toBe('abc');
  });

  it('returns an Arabic custom prompt byte-identical after trimming', () => {
    const prompt = '  تعليمات مُشكَّلة: «مسألة» ــ لا تلخّص، واكتب النثر.  ';
    const instruction = buildCleanupSystemInstruction(prompt);

    expect(instruction).toBe(prompt.trim());
    expect(instruction).toBe('تعليمات مُشكَّلة: «مسألة» ــ لا تلخّص، واكتب النثر.');
  });

  it('appends no server wrapper text around the user prompt', () => {
    const instruction = buildCleanupSystemInstruction(TEST_CLEAN_PROMPT);

    expect(instruction).toBe(TEST_CLEAN_PROMPT);
    expect(instruction).not.toContain('Additional user-specific preferences');
    expect(instruction).not.toContain('Final server-enforced constraints');
    expect(instruction).not.toContain('أنت محرر متخصص');
  });
});

function upstreamSuccess(): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: 'نص ناتج' }] } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function testEnv(): Env {
  return { GEMINI_API_KEY: 'test-key', ALLOW_DEV_UPSTREAM: '0' };
}

function cleanPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    text: 'هذا نص تجريبي طويل بما يكفي للاختبار.',
    phase: 'section',
    cleanPrompt: TEST_CLEAN_PROMPT,
    ...overrides,
  };
}

function testRequest(overrides: Record<string, unknown> = {}): Request {
  return new Request('http://localhost/api/clean', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(cleanPayload(overrides)),
  });
}

describe('handleClean request validation', () => {
  it('rejects a missing cleanPrompt without calling the provider', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return upstreamSuccess();
    };

    await expect(
      handleClean(testRequest({ cleanPrompt: undefined }), testEnv(), {}, 'req_missing_prompt', {
        fetchImpl,
        sleep: async () => undefined,
        random: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    expect(calls).toBe(0);
  });

  it('rejects a whitespace-only cleanPrompt without calling the provider', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return upstreamSuccess();
    };

    await expect(
      handleClean(testRequest({ cleanPrompt: '   \n\t  ' }), testEnv(), {}, 'req_blank_prompt', {
        fetchImpl,
        sleep: async () => undefined,
        random: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });
    expect(calls).toBe(0);
  });

  it('sends the trimmed cleanPrompt as the sole system instruction', async () => {
    const sentPrompt = '  تعليمات مخصصة: استخدم «مسألة» ولا تلخّص.  ';
    let upstreamBody: {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
    } | null = null;
    const fetchImpl: typeof fetch = async (_url, init) => {
      upstreamBody = JSON.parse(String(init?.body));
      return upstreamSuccess();
    };

    const response = await handleClean(
      testRequest({ cleanPrompt: sentPrompt }),
      testEnv(),
      {},
      'req_prompt_passthrough',
      { fetchImpl },
    );

    expect(response.status).toBe(200);
    expect(upstreamBody).not.toBeNull();
    const body = upstreamBody as unknown as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    expect(body.systemInstruction.parts[0]?.text).toBe(sentPrompt.trim());
    expect(body.systemInstruction.parts[0]?.text).toBe('تعليمات مخصصة: استخدم «مسألة» ولا تلخّص.');
    expect(body.contents[0]?.parts[0]?.text).toContain('شريحة التفريغ الخاصة بهذا المقطع فقط');
  });

  it('raw phase sends the text verbatim as the only user message', async () => {
    const rawText = 'سطر أول من النص التجريبي\n\nسطر ثانٍ من النص التجريبي الطويل بما يكفي.';
    let upstreamBody: {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
    } | null = null;
    const fetchImpl: typeof fetch = async (_url, init) => {
      upstreamBody = JSON.parse(String(init?.body));
      return upstreamSuccess();
    };

    const response = await handleClean(
      testRequest({ text: rawText, phase: 'raw', cleanPrompt: 'أرسل ثلاث نقاط فقط' }),
      testEnv(),
      {},
      'req_raw_passthrough',
      { fetchImpl },
    );

    expect(response.status).toBe(200);
    const body = upstreamBody as unknown as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    expect(body.systemInstruction.parts[0]?.text).toBe('أرسل ثلاث نقاط فقط');
    expect(body.contents[0]?.parts[0]?.text).toBe(rawText);
  });
});

describe('handleClean transient retries', () => {
  it('retries transient 5xx with exponential backoff, jitter, and Retry-After, then succeeds', async () => {
    let calls = 0;
    const delays: number[] = [];
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('', { status: 503, headers: { 'retry-after': '2' } });
      }
      if (calls === 2) return new Response('', { status: 503 });
      return upstreamSuccess();
    };

    const response = await handleClean(testRequest(), testEnv(), {}, 'req_retry', {
      fetchImpl,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
      random: () => 0,
    });

    expect(response.status).toBe(200);
    expect(calls).toBe(3);
    expect(delays).toEqual([2000, 2000]);
  });

  it('retries an empty 200 (thoughts-only response) and then succeeds', async () => {
    // gemini-3.6-flash occasionally returns STOP with only thought parts and
    // no content; that must be retried, not surfaced as an empty result.
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: { parts: [{ thought: true, text: 'thinking only, no answer' }] },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return upstreamSuccess();
    };

    const response = await handleClean(testRequest(), testEnv(), {}, 'req_empty_retry', {
      fetchImpl,
      sleep: async () => undefined,
      random: () => 0,
    });

    expect(response.status).toBe(200);
    expect(calls).toBe(2);
  });

  it('surfaces provider_invalid_response when every attempt returns no text', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    await expect(
      handleClean(testRequest(), testEnv(), {}, 'req_all_empty', {
        fetchImpl,
        sleep: async () => undefined,
        random: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'provider_invalid_response', status: 502 });
    expect(calls).toBe(3);
  });

  it('retries 429 only when Retry-After permits and keeps retries capped', async () => {
    let calls = 0;
    const delays: number[] = [];
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return new Response('', { status: 429, headers: { 'retry-after': '2' } });
      return upstreamSuccess();
    };

    const response = await handleClean(testRequest(), testEnv(), {}, 'req_429', {
      fetchImpl,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
      random: () => 0,
    });

    expect(response.status).toBe(200);
    expect(calls).toBe(2);
    expect(delays).toEqual([2000]);
  });

  it('surfaces provider_unavailable after at most three attempts', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response('', { status: 503 });
    };

    await expect(
      handleClean(testRequest(), testEnv(), {}, 'req_exhausted', {
        fetchImpl,
        sleep: async () => undefined,
        random: () => 0,
      }),
    ).rejects.toMatchObject({ code: 'provider_unavailable', status: 503 });
    expect(calls).toBe(3);
  });

  it.each([
    [400, 'provider_bad_request'],
    [401, 'provider_auth_failed'],
    [403, 'provider_auth_failed'],
  ])('does not retry permanent HTTP %i', async (status, code) => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response('', { status });
    };

    await expect(
      handleClean(testRequest(), testEnv(), {}, 'req_permanent', {
        fetchImpl,
        sleep: async () => undefined,
        random: () => 0,
      }),
    ).rejects.toMatchObject({ code });
    expect(calls).toBe(1);
  });
});

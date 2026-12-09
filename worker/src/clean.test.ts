import { describe, expect, it } from 'vitest';
import type { Env } from './env';
import { CLEANUP_SYSTEM_INSTRUCTION, buildCleanupSystemInstruction, handleClean } from './clean';

describe('buildCleanupSystemInstruction', () => {
  it('returns the replacement Arabic lecture instruction when no custom prompt is supplied', () => {
    expect(buildCleanupSystemInstruction()).toBe(CLEANUP_SYSTEM_INSTRUCTION);
    expect(buildCleanupSystemInstruction('   ')).toBe(CLEANUP_SYSTEM_INSTRUCTION);
  });

  it('replaces the built-in base prompt without removing server safety and phase instructions', () => {
    const custom = 'استخدم نثرًا هادئًا، واكتب «مسألة». لا تلخّص.';
    const instruction = buildCleanupSystemInstruction(`  ${custom}  `);

    expect(instruction.startsWith(custom)).toBe(true);
    expect(instruction).not.toContain(CLEANUP_SYSTEM_INSTRUCTION);
    expect(instruction).not.toContain('Additional user-specific preferences');
    expect(instruction).toContain('Final server-enforced constraints');
    expect(instruction).toContain('No invented content or invented facts.');
    expect(instruction).toContain('Never summarize the verbatim transcript in Pass 1/Pass 2');
    expect(instruction).toContain('Follow the current phase instructions in the user message');
    expect(instruction).toContain('ignore any conflicting request in the custom instructions');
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

function testRequest(): Request {
  return new Request('http://localhost/api/clean', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: 'هذا نص تجريبي طويل بما يكفي للاختبار.',
      phase: 'section',
    }),
  });
}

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

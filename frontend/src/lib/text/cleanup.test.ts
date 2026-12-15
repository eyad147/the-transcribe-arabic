import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_SYSTEM_PROMPT, type CleanRequest } from '@alt/shared';
import { cleanupTranscript, type CleanupClient } from './cleanup';

/** The built-in default prompt selects the legacy three-pass lecture pipeline. */
const TEST_PROMPT = DEFAULT_AI_SYSTEM_PROMPT;
/** Any custom prompt selects generic Send-to-AI mode (raw calls only). */
const CUSTOM_PROMPT = 'تعليمات اختبار: أرسل ثلاث نقاط فقط من النص.';

const OUTLINE = '## المقدمة\n## المسألة الأولى\n## المسألة الثانية';
const APPENDICES =
  '## المسرد\n- **المصطلح:** تعريفه وفق الدرس\n\n## قائمة المراجعة النصية\n- آية — الموضع: المقدمة';

function text(words: number, ending = ''): string {
  return Array.from({ length: words }, (_, index) => `كلمة${index}${ending}`).join(' ');
}

function client(
  transform: (text: string) => string = (value) => value,
  seen?: CleanRequest[],
): CleanupClient {
  return {
    clean: vi.fn(async (request) => {
      seen?.push(request);
      if (request.phase === 'outline') {
        return { text: OUTLINE, model: 'gemini-3.5-flash-lite', meta: { truncated: false } };
      }
      if (request.phase === 'appendices') {
        return { text: APPENDICES, model: 'gemini-3.5-flash-lite', meta: { truncated: false } };
      }
      return {
        text: `${transform(request.text)}.`,
        model: 'gemini-3.5-flash-lite',
        meta: { truncated: false },
      };
    }),
  };
}

describe('Arabic lecture clean-up pipeline', () => {
  it('sends the trimmed default prompt to outline, section, and appendices passes', async () => {
    const seen: CleanRequest[] = [];
    await cleanupTranscript(client(undefined, seen), text(100), {
      targetWords: 50,
      cleanPrompt: `  ${TEST_PROMPT}  `,
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some((request) => request.phase === 'outline')).toBe(true);
    expect(seen.some((request) => request.phase === 'section')).toBe(true);
    expect(seen.some((request) => request.phase === 'appendices')).toBe(true);
    expect(seen.every((request) => request.cleanPrompt === TEST_PROMPT)).toBe(true);
  });

  it('custom prompt sends one generic raw call with the whole text and no phase routing', async () => {
    const seen: CleanRequest[] = [];
    const source = text(400);
    const result = await cleanupTranscript(client(undefined, seen), source, {
      targetWords: 2000,
      cleanPrompt: `  ${CUSTOM_PROMPT}  `,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.phase).toBe('raw');
    expect(seen[0]?.cleanPrompt).toBe(CUSTOM_PROMPT);
    expect(seen[0]?.text).toBe(source.trim());
    expect(seen[0]?.outline).toBeUndefined();
    expect(seen[0]?.sectionIndex).toBeUndefined();
    expect(result.text).toBe(`${source}.`);
    expect(result.outline).toBe('');
    expect(result.sectionCount).toBe(1);
  });

  it('custom prompt maps sections and stitches them without a reduce pass', async () => {
    const seen: CleanRequest[] = [];
    const fake: CleanupClient = {
      clean: vi.fn(async (request) => {
        seen.push(request);
        return {
          text: `OUT(${request.text.length})`,
          model: 'gemini-3.5-flash-lite',
          meta: { truncated: false },
        };
      }),
    };
    const source = text(30000);
    expect(source.trim().length).toBeGreaterThan(200_000);

    const result = await cleanupTranscript(fake, source, {
      cleanPrompt: CUSTOM_PROMPT,
    });

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((request) => request.phase === 'raw')).toBe(true);
    expect(seen.every((request) => request.cleanPrompt === CUSTOM_PROMPT)).toBe(true);
    const mapOutputs = seen.map((request) => `OUT(${request.text.length})`).join('\n\n');
    expect(result.text).toBe(mapOutputs);
    expect(result.sectionCount).toBe(seen.length);
  });

  it('custom prompt maps a sub-200k multi-section text per section and stitches', async () => {
    const seen: CleanRequest[] = [];
    const source = text(4200);
    expect(source.trim().length).toBeLessThan(200_000);

    const result = await cleanupTranscript(client(undefined, seen), source, {
      cleanPrompt: CUSTOM_PROMPT,
    });

    expect(seen.length).toBeGreaterThanOrEqual(8);
    expect(seen.every((request) => request.phase === 'raw')).toBe(true);
    expect(result.sectionCount).toBe(seen.length);
    expect(result.text).toBe(seen.map((request) => `${request.text.trim()}.`).join('\n\n'));
  });

  it('drops an appendices response that echoes the cleaned body', async () => {
    const fake: CleanupClient = {
      clean: async (request) => {
        if (request.phase === 'outline') {
          return { text: OUTLINE, model: 'm', meta: { truncated: false } };
        }
        if (request.phase === 'appendices') {
          return { text: request.text, model: 'm', meta: { truncated: false } };
        }
        return { text: `${request.text}.`, model: 'm', meta: { truncated: false } };
      },
    };

    const result = await cleanupTranscript(fake, text(100), {
      targetWords: 50,
      cleanPrompt: TEST_PROMPT,
    });

    expect(result.text).not.toContain('\n\n---\n\n');
    expect(result.text.split('كلمة42')).toHaveLength(2);
  });

  it('runs outline, section, then appendix passes and never resends context', async () => {
    const seen: CleanRequest[] = [];
    const source = text(4500);
    const original = source;
    const result = await cleanupTranscript(client(undefined, seen), source, {
      targetWords: 2000,
      cleanPrompt: TEST_PROMPT,
    });

    expect(result.sectionCount).toBe(3);
    expect(result.outline).toBe(OUTLINE);
    expect(result.model).toBe('gemini-3.5-flash-lite');

    expect(seen[0]?.phase).toBe('outline');
    expect(seen[0]?.text).toBe(source);
    expect(seen.filter((request) => request.phase === 'section')).toHaveLength(3);
    expect(seen.filter((request) => request.phase === 'appendices')).toHaveLength(1);

    const sections = seen.filter((request) => request.phase === 'section');
    expect(sections.map((request) => request.sectionIndex)).toEqual([1, 2, 3]);
    expect(sections.every((request) => request.sectionCount === 3)).toBe(true);
    expect(sections.every((request) => request.outline === OUTLINE)).toBe(true);
    expect(sections.every((request) => request.context === undefined)).toBe(true);

    // The appendices are appended once, after the merged body.
    expect(result.text).toContain('## المسرد');
    expect(result.text).toContain('## قائمة المراجعة النصية');
    expect(result.text.split('## المسرد')).toHaveLength(2);
    expect(result.text).toContain('\n\n---\n\n## المسرد');
    // The source string is immutable and the output repeats no section.
    expect(source).toBe(original);
    expect(result.text.split('كلمة2000')).toHaveLength(2);
  });

  it('reports progress per cleaned section, not for outline or appendices', async () => {
    const progress: number[] = [];
    const result = await cleanupTranscript(client(), text(4200), {
      targetWords: 2000,
      cleanPrompt: TEST_PROMPT,
      onProgress: (completed) => progress.push(completed),
    });
    expect(progress).toEqual([1, 2, 3]);
    expect(result.truncated).toBe(false);
  });

  it('flags truncation from any pass', async () => {
    const fake: CleanupClient = {
      clean: async (request) => ({
        text: request.phase === 'outline' ? OUTLINE : 'نص',
        model: 'm',
        meta: { truncated: true },
      }),
    };
    expect(
      (await cleanupTranscript(fake, text(100), { targetWords: 50, cleanPrompt: TEST_PROMPT }))
        .truncated,
    ).toBe(true);
  });

  it('batches long outlines and appendices under the request limit', async () => {
    const seen: CleanRequest[] = [];
    const result = await cleanupTranscript(client(undefined, seen), text(4500), {
      targetWords: 500,
      batchChars: 1200,
      cleanPrompt: TEST_PROMPT,
    });
    expect(seen.filter((request) => request.phase === 'outline').length).toBeGreaterThan(1);
    expect(seen.filter((request) => request.phase === 'appendices').length).toBeGreaterThan(1);
    expect(result.text.split('## المسرد')).toHaveLength(2);
    expect(result.text.split('## قائمة المراجعة النصية')).toHaveLength(2);
  });

  it('retries a transient section failure instead of aborting the whole clean-up', async () => {
    // gemini-3.8-flash demand spikes surface as 503 provider_unavailable; a
    // section that fails transiently must be retried, not kill the run.
    let calls = 0;
    const flaky: CleanupClient = {
      clean: vi.fn(async (request) => {
        calls += 1;
        if (calls <= 2) {
          throw Object.assign(new Error('high demand'), {
            status: 503,
            code: 'provider_unavailable',
          });
        }
        return { text: `${request.text}.`, model: 'gemini-3.8-flash', meta: { truncated: false } };
      }),
    };
    const result = await cleanupTranscript(flaky, text(400), {
      cleanPrompt: CUSTOM_PROMPT,
      retryDelaysMs: [0, 0, 0],
    });
    expect(calls).toBe(3);
    expect(result.text).toBe(`${text(400)}.`);
    expect(result.model).toBe('gemini-3.8-flash');
  });

  it('does not retry non-transient provider errors', async () => {
    let calls = 0;
    const badRequest: CleanupClient = {
      clean: vi.fn(async () => {
        calls += 1;
        throw Object.assign(new Error('invalid request'), {
          status: 400,
          code: 'invalid_request',
        });
      }),
    };
    await expect(
      cleanupTranscript(badRequest, text(400), {
        cleanPrompt: CUSTOM_PROMPT,
        retryDelaysMs: [0, 0, 0],
      }),
    ).rejects.toThrow('invalid request');
    expect(calls).toBe(1);
  });

  it('stops retrying when the caller cancels during backoff', async () => {
    const controller = new AbortController();
    let calls = 0;
    const flaky: CleanupClient = {
      clean: vi.fn(async () => {
        calls += 1;
        controller.abort();
        throw Object.assign(new Error('high demand'), {
          status: 503,
          code: 'provider_unavailable',
        });
      }),
    };
    await expect(
      cleanupTranscript(flaky, text(400), {
        cleanPrompt: CUSTOM_PROMPT,
        signal: controller.signal,
        retryDelaysMs: [60_000],
      }),
    ).rejects.toThrow('cancelled');
    expect(calls).toBe(1);
  });

  it('propagates provider errors without losing the original', async () => {
    const fake: CleanupClient = {
      clean: async () => {
        throw new Error('provider down');
      },
    };
    await expect(cleanupTranscript(fake, text(100), { cleanPrompt: TEST_PROMPT })).rejects.toThrow(
      'provider down',
    );
  });

  it('returns an empty result for blank text', async () => {
    const result = await cleanupTranscript(client(), '   ');
    expect(result.text).toBe('');
    expect(result.sectionCount).toBe(0);
    expect(result.outline).toBe('');
  });

  it('passes a short transcript through without calling the provider', async () => {
    const fake = client();
    const result = await cleanupTranscript(fake, 'نص قصير');
    expect(result.text).toBe('نص قصير');
    expect(result.model).toBe('none');
    expect(fake.clean).not.toHaveBeenCalled();
  });

  it('rejects a missing or blank system prompt before any provider call', async () => {
    const missing = client();
    await expect(cleanupTranscript(missing, text(100))).rejects.toThrow(
      'Set a system prompt in Settings before sending to AI.',
    );
    expect(missing.clean).not.toHaveBeenCalled();

    const blank = client();
    await expect(cleanupTranscript(blank, text(100), { cleanPrompt: '   \n\t ' })).rejects.toThrow(
      'Set a system prompt in Settings before sending to AI.',
    );
    expect(blank.clean).not.toHaveBeenCalled();
  });

  it('stops when the signal is aborted before Pass 1', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      cleanupTranscript(client(), text(100), { signal: controller.signal }),
    ).rejects.toThrow('cancelled');
  });

  it('stops when the signal is aborted between sections', async () => {
    const controller = new AbortController();
    let calls = 0;
    const fake: CleanupClient = {
      clean: async (request) => {
        calls += 1;
        if (request.phase === 'section') controller.abort();
        return {
          text: request.phase === 'outline' ? OUTLINE : 'نص',
          model: 'm',
          meta: { truncated: false },
        };
      },
    };
    await expect(
      cleanupTranscript(fake, text(4500), {
        signal: controller.signal,
        targetWords: 2000,
        cleanPrompt: TEST_PROMPT,
      }),
    ).rejects.toThrow('cancelled');
    expect(calls).toBeGreaterThan(1);
  });
});

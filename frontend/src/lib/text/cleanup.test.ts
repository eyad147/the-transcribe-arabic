import { describe, expect, it, vi } from 'vitest';
import { cleanupTranscript, type CleanupClient } from './cleanup';
import { countWords } from './sections';

function text(words: number): string {
  return Array.from({ length: words }, (_, index) => `كلمة${index}`).join(' ');
}

function client(transform: (text: string) => string = (value) => value): CleanupClient {
  return {
    clean: vi.fn(async (request) => ({
      text: `${transform(request.text)}.`,
      model: 'gemini-3.5-flash-lite',
      meta: { truncated: false },
    })),
  };
}

describe('clean-up orchestration', () => {
  it('sends sections with context but returns no duplicated context', async () => {
    const seen: Array<{ text: string; context?: string }> = [];
    const fake: CleanupClient = {
      clean: vi.fn(async (request) => {
        seen.push({ text: request.text, ...(request.context ? { context: request.context } : {}) });
        return { text: request.text, model: 'm', meta: { truncated: false } };
      }),
    };
    const source = text(4500);
    const result = await cleanupTranscript(fake, source, { targetWords: 2000, contextWords: 50 });
    expect(result.sectionCount).toBe(3);
    expect(seen[1]?.context?.split(' ')).toHaveLength(50);
    expect(seen[0]?.context).toBeUndefined();
    expect(result.text.split('\n\n')).toHaveLength(3);
    // Context is only ever prompt material: the stitched output has exactly
    // one copy of every source word.
    expect(countWords(result.text)).toBe(4500);
  });

  it('reports progress and preserves the model id', async () => {
    const progress: number[] = [];
    const result = await cleanupTranscript(client(), text(4200), {
      targetWords: 2000,
      onProgress: (completed) => progress.push(completed),
    });
    expect(progress).toEqual([1, 2, 3]);
    expect(result.model).toBe('gemini-3.5-flash-lite');
    expect(result.truncated).toBe(false);
  });

  it('flags truncated sections', async () => {
    const fake: CleanupClient = {
      clean: async () => ({ text: 'نص', model: 'm', meta: { truncated: true } }),
    };
    expect((await cleanupTranscript(fake, text(100), { targetWords: 50 })).truncated).toBe(true);
  });

  it('propagates provider errors without losing the original', async () => {
    const fake: CleanupClient = {
      clean: async () => {
        throw new Error('provider down');
      },
    };
    await expect(cleanupTranscript(fake, text(100))).rejects.toThrow('provider down');
  });

  it('returns an empty result for blank text', async () => {
    const result = await cleanupTranscript(client(), '   ');
    expect(result.text).toBe('');
    expect(result.sectionCount).toBe(0);
  });

  it('passes a short section through without calling the provider', async () => {
    const fake = client();
    const result = await cleanupTranscript(fake, 'نص قصير');
    expect(result.text).toBe('نص قصير');
    expect(fake.clean).not.toHaveBeenCalled();
  });

  it('stops when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      cleanupTranscript(client(), text(100), { signal: controller.signal }),
    ).rejects.toThrow('cancelled');
  });
});

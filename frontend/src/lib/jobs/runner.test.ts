import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { TranscriptionRunner, resetFailedChunks, type TranscribeCaller } from './runner';
import type {
  ChunkRecord,
  JobStore,
  TranscriptionJob,
  TranscriptRecord,
  UsageRecord,
} from './types';

class MemoryStore implements JobStore {
  jobs = new Map<string, TranscriptionJob>();
  chunks = new Map<string, ChunkRecord>();
  transcripts = new Map<string, TranscriptRecord>();
  usage: UsageRecord[] = [];

  async putJob(job: TranscriptionJob): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }
  async getJob(id: string): Promise<TranscriptionJob | undefined> {
    return this.jobs.get(id);
  }
  async putChunk(chunk: ChunkRecord): Promise<void> {
    this.chunks.set(chunk.id, structuredClone(chunk));
  }
  async putChunks(chunks: ChunkRecord[]): Promise<void> {
    for (const chunk of chunks) this.chunks.set(chunk.id, structuredClone(chunk));
  }
  async listChunks(jobId: string): Promise<ChunkRecord[]> {
    return [...this.chunks.values()]
      .filter((chunk) => chunk.jobId === jobId)
      .sort((a, b) => a.index - b.index)
      .map((chunk) => structuredClone(chunk));
  }
  async putTranscript(transcript: TranscriptRecord): Promise<void> {
    this.transcripts.set(transcript.jobId, structuredClone(transcript));
  }
  async getTranscript(jobId: string): Promise<TranscriptRecord | undefined> {
    return this.transcripts.get(jobId);
  }
  async addUsage(usage: UsageRecord): Promise<void> {
    this.usage.push(structuredClone(usage));
  }
}

function makeJob(): TranscriptionJob {
  return {
    id: 'job_0123456789abcdef',
    createdAt: 1,
    updatedAt: 1,
    status: 'queued',
    source: {
      name: 'lecture.mp3',
      size: 100,
      lastModified: 1,
      mimeType: 'audio/mpeg',
      durationSeconds: 100,
      hasVideo: false,
      extension: 'mp3',
      trackIndex: null,
      audioTracks: [],
      fingerprint: 'fp',
    },
    settings: {
      provider: 'cohere',
      chunkSeconds: 60,
      overlapSeconds: 8,
      audioProfile: 'mp3-48',
      language: 'ar',
      keepSourceCopy: false,
    },
    chunkCount: 2,
    completedChunks: 0,
    failedChunks: 0,
    reviewChunks: 0,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
}

const PLAN = [
  { index: 0, start: 0, end: 60, duration: 60 },
  { index: 1, start: 52, end: 100, duration: 48 },
];

function extractChunk() {
  return vi.fn(async () => ({
    blob: new Blob([new Uint8Array(64)], { type: 'audio/mpeg' }),
    filename: 'chunk.mp3',
  }));
}

function successClient(texts: string[]): TranscribeCaller {
  let call = 0;
  return {
    transcribe: vi.fn(async () => {
      const text = texts[call] ?? texts[texts.length - 1] ?? '';
      call += 1;
      return {
        model: 'cohere-transcribe-arabic-07-2026',
        text,
        meta: { requestBytes: 64, elapsedMs: 10, attempts: 1 },
      };
    }),
  };
}

function options(store: MemoryStore, client: TranscribeCaller, job = makeJob()) {
  return {
    job,
    plan: PLAN,
    client,
    store,
    extractChunk: extractChunk(),
    sleep: vi.fn(async () => undefined),
    random: () => 0,
    now: () => 1000,
    maxAttempts: 3,
  };
}

describe('transcription runner', () => {
  it('processes chunks sequentially and merges the overlap', async () => {
    const store = new MemoryStore();
    const client = successClient([
      'بدأنا المحاضرة بالحديث عن الطاقة الحرارية وتحولاتها',
      'الطاقة الحرارية وتحولاتها ثم انتقلنا إلى القانون الأول',
    ]);
    const runner = new TranscriptionRunner(options(store, client));
    const { job, chunks } = await runner.start();

    expect(job.status).toBe('completed');
    expect(job.completedChunks).toBe(2);
    expect(chunks.every((chunk) => chunk.status === 'completed')).toBe(true);
    expect(chunks[1]?.text).toContain('انتقلنا');
    expect(store.transcripts.get(job.id)?.verbatim).toBe(
      'بدأنا المحاضرة بالحديث عن الطاقة الحرارية وتحولاتها ثم انتقلنا إلى القانون الأول',
    );
    expect(store.usage).toHaveLength(2);
    expect(store.usage.every((record) => record.success)).toBe(true);
    expect(job.finishedAt).toBe(1000);

    const calls = (client.transcribe as unknown as { mock: { calls: Array<[unknown]> } }).mock.calls;
    for (const [input] of calls) {
      expect((input as { chunkId: string }).chunkId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    }
  });

  it('does not re-submit completed chunks on resume', async () => {
    const store = new MemoryStore();
    await store.putChunk({
      id: 'job_0123456789abcdef-0',
      jobId: 'job_0123456789abcdef',
      index: 0,
      start: 0,
      end: 60,
      duration: 60,
      status: 'completed',
      attempts: 1,
      provider: 'cohere',
      model: 'm',
      text: 'الجزء الأول من المحاضرة',
      segments: null,
      error: null,
      unknownOutcome: false,
      lastAttemptKey: 'att_0123456789abcdef',
      updatedAt: 1,
    });
    const client = successClient(['الجزء الثاني من المحاضرة']);
    const runner = new TranscriptionRunner(options(store, client));
    const { chunks } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(1);
    expect(chunks[0]?.status).toBe('completed');
    expect(store.transcripts.values().next().value?.verbatim).toContain('الجزء الأول');
  });

  it('retries a 429 honouring Retry-After, then succeeds', async () => {
    const store = new MemoryStore();
    const sleep = vi.fn(async () => undefined);
    let call = 0;
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        call += 1;
        if (call === 1) {
          throw new ApiError(429, 'provider_rate_limited', 'slow down', { retryAfterSeconds: 2 });
        }
        return {
          model: 'm',
          text: 'نص',
          meta: { requestBytes: 64, elapsedMs: 5, attempts: 1 },
        };
      }),
    };
    const runner = new TranscriptionRunner({ ...options(store, client), sleep });
    const { job, chunks } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(3); // chunk0 retry + chunk1
    expect(sleep).toHaveBeenCalledWith(2000, expect.anything());
    expect(chunks[0]?.attempts).toBe(2);
    expect(job.status).toBe('completed');
  });

  it('does not retry permanent 400 errors and continues with other chunks', async () => {
    const store = new MemoryStore();
    let call = 0;
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        call += 1;
        if (call === 1) throw new ApiError(422, 'provider_bad_request', 'bad chunk');
        return { model: 'm', text: 'نص جيد', meta: { requestBytes: 64, elapsedMs: 5, attempts: 1 } };
      }),
    };
    const runner = new TranscriptionRunner(options(store, client));
    const { job, chunks } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(2);
    expect(chunks[0]?.status).toBe('failed');
    expect(chunks[1]?.status).toBe('completed');
    expect(job.status).toBe('failed');
    expect(job.failedChunks).toBe(1);
  });

  it('retries a transient network error that never reached the provider', async () => {
    const store = new MemoryStore();
    let call = 0;
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        call += 1;
        if (call === 1) {
          throw new ApiError(0, 'provider_network_error', 'connection refused', {
            possiblyProcessed: false,
          });
        }
        return { model: 'm', text: 'نص', meta: { requestBytes: 64, elapsedMs: 5, attempts: 1 } };
      }),
    };
    const runner = new TranscriptionRunner(options(store, client));
    const { job, chunks } = await runner.start();
    expect(chunks[0]?.status).toBe('completed');
    expect(chunks[0]?.attempts).toBe(2);
    expect(job.status).toBe('completed');
  });

  it('reports an unknown provider outcome instead of retrying', async () => {
    const store = new MemoryStore();
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        throw new ApiError(0, 'provider_network_error', 'connection lost', {
          possiblyProcessed: true,
        });
      }),
    };
    const runner = new TranscriptionRunner(options(store, client));
    const { job, chunks } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(2);
    expect(chunks[0]?.status).toBe('unknown');
    expect(chunks[0]?.unknownOutcome).toBe(true);
    expect(job.status).toBe('failed');
  });

  it('gives up after the attempt limit', async () => {
    const store = new MemoryStore();
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        throw new ApiError(503, 'provider_unavailable', 'down');
      }),
    };
    const runner = new TranscriptionRunner({ ...options(store, client), maxAttempts: 2 });
    const { chunks } = await runner.start();
    expect(chunks[0]?.attempts).toBe(2);
    expect(chunks[0]?.status).toBe('failed');
    expect(chunks[0]?.error?.code).toBe('provider_unavailable');
    expect(chunks[0]?.error?.retryable).toBe(true);
  });

  it('pauses after the current chunk and resumes', async () => {
    const store = new MemoryStore();
    let runner: TranscriptionRunner | null = null;
    let call = 0;
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        call += 1;
        if (call === 1) runner?.pause();
        return { model: 'm', text: `نص ${call}`, meta: { requestBytes: 64, elapsedMs: 1, attempts: 1 } };
      }),
    };
    runner = new TranscriptionRunner(options(store, client));
    const startPromise = runner.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.transcribe).toHaveBeenCalledTimes(1);
    expect(store.jobs.get('job_0123456789abcdef')?.status).toBe('paused');
    runner.resume();

    const job = runner as TranscriptionRunner;
    await startPromise;
    await new Promise((resolve) => setTimeout(resolve, 20));
    void job;
    expect(store.transcripts.get('job_0123456789abcdef')?.verbatim).toBeTruthy();
  });

  it('cancels between chunks', async () => {
    const store = new MemoryStore();
    let runner: TranscriptionRunner | null = null;
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        runner?.cancel();
        return { model: 'm', text: 'نص', meta: { requestBytes: 64, elapsedMs: 1, attempts: 1 } };
      }),
    };
    runner = new TranscriptionRunner(options(store, client));
    const { job } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(1);
    expect(job.status).toBe('cancelled');
  });

  it('stops the job on provider credential failure', async () => {
    const store = new MemoryStore();
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        throw new ApiError(502, 'provider_auth_failed', 'bad key');
      }),
    };
    const runner = new TranscriptionRunner(options(store, client));
    const { job } = await runner.start();
    expect(client.transcribe).toHaveBeenCalledTimes(1);
    expect(job.status).toBe('failed');
    expect(job.error?.code).toBe('provider_auth_failed');
  });

  it('resets failed chunks for a manual retry', async () => {
    const store = new MemoryStore();
    const client: TranscribeCaller = {
      transcribe: vi.fn(async () => {
        throw new ApiError(422, 'provider_bad_request', 'bad');
      }),
    };
    const runner = new TranscriptionRunner(options(store, client));
    await runner.start();
    const chunks = await resetFailedChunks(store, 'job_0123456789abcdef');
    expect(chunks.filter((chunk) => chunk.status === 'pending')).toHaveLength(2);
    expect(chunks[0]?.attempts).toBe(0);
  });
});

import { createOpaqueId, isRetryableError, type ProviderId } from '@alt/shared';
import { ApiError } from '../api/client';
import { ChunkTooLargeError } from '../audio/converter';
import { mergeTranscripts } from '../merge/merge';
import type { PlannedChunk } from '../audio/plan';
import type {
  ChunkRecord,
  JobStore,
  TranscriptionJob,
  TranscriptRecord,
  UsageRecord,
} from './types';

export interface ChunkAudio {
  blob: Blob;
  filename: string;
}

export type ExtractChunk = (chunk: PlannedChunk, signal: AbortSignal) => Promise<ChunkAudio>;

export interface TranscribeCaller {
  transcribe(input: {
    provider: ProviderId;
    blob: Blob;
    filename: string;
    jobId: string;
    chunkId: string;
    idempotencyKey: string;
    language: 'ar' | 'en';
    signal?: AbortSignal;
  }): Promise<{
    model: string;
    text: string;
    segments?: Array<{ start: number; end: number; text: string }>;
    meta: { requestBytes: number; elapsedMs: number; attempts: number };
  }>;
}

export interface RunnerOptions {
  job: TranscriptionJob;
  plan: PlannedChunk[];
  client: TranscribeCaller;
  store: JobStore;
  extractChunk: ExtractChunk;
  onUpdate?: (job: TranscriptionJob, chunks: ChunkRecord[]) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  now?: () => number;
  maxAttempts?: number;
  maxBackoffMs?: number;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

function chunkRecordId(jobId: string, index: number): string {
  // Must match the Worker's opaque-id contract: URL-safe, 8-64 chars.
  return `${jobId}-${index}`;
}

function newChunk(jobId: string, planned: PlannedChunk, now: number): ChunkRecord {
  return {
    id: chunkRecordId(jobId, planned.index),
    jobId,
    index: planned.index,
    start: planned.start,
    end: planned.end,
    duration: planned.duration,
    status: 'pending',
    attempts: 0,
    provider: null,
    model: null,
    text: null,
    segments: null,
    error: null,
    unknownOutcome: false,
    lastAttemptKey: null,
    updatedAt: now,
  };
}

/**
 * Sequential, resumable transcription runner. One chunk at a time; each result
 * is persisted before the next chunk starts. Retries are limited to transient
 * failures, and an interrupted upload is reported as "unknown outcome" rather
 * than being retried and potentially double-charging the provider.
 */
export class TranscriptionRunner {
  private readonly job: TranscriptionJob;
  private readonly plan: PlannedChunk[];
  private readonly client: TranscribeCaller;
  private readonly store: JobStore;
  private readonly extractChunk: ExtractChunk;
  private readonly onUpdate?: RunnerOptions['onUpdate'];
  private readonly sleep: NonNullable<RunnerOptions['sleep']>;
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly maxAttempts: number;
  private readonly maxBackoffMs: number;

  private chunks: ChunkRecord[] = [];
  private paused = false;
  private cancelled = false;
  private running = false;
  private fatal = false;
  private abortController = new AbortController();
  private resumeWaiters: Array<() => void> = [];

  constructor(options: RunnerOptions) {
    this.job = options.job;
    this.plan = options.plan;
    this.client = options.client;
    this.store = options.store;
    this.extractChunk = options.extractChunk;
    this.onUpdate = options.onUpdate;
    this.sleep = options.sleep ?? abortableSleep;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
    this.maxAttempts = options.maxAttempts ?? 4;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
  }

  get currentChunks(): ChunkRecord[] {
    return [...this.chunks];
  }

  isRunning(): boolean {
    return this.running;
  }

  pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
    this.job.status = 'paused';
    this.touch();
    void this.persistJob();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.job.status = 'processing';
    this.touch();
    void this.persistJob();
    const waiters = this.resumeWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  cancel(): void {
    this.cancelled = true;
    this.abortController.abort(new Error('cancelled by user'));
    const waiters = this.resumeWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  private emit(): void {
    this.onUpdate?.({ ...this.job }, this.currentChunks);
  }

  private touch(): void {
    this.job.updatedAt = this.now();
  }

  private async persistJob(): Promise<void> {
    await this.store.putJob({ ...this.job });
  }

  private recount(): void {
    this.job.completedChunks = this.chunks.filter((chunk) => chunk.status === 'completed').length;
    this.job.failedChunks = this.chunks.filter(
      (chunk) => chunk.status === 'failed' || chunk.status === 'unknown',
    ).length;
    this.job.reviewChunks = this.chunks.filter((chunk) => chunk.unknownOutcome).length;
  }

  private async waitIfPaused(): Promise<void> {
    while (this.paused && !this.cancelled) {
      await new Promise<void>((resolve) => this.resumeWaiters.push(resolve));
    }
  }

  private delayFor(attempt: number, retryAfterSeconds?: number): number {
    if (retryAfterSeconds !== undefined) {
      return Math.min(Math.max(retryAfterSeconds * 1000, 0), this.maxBackoffMs);
    }
    const base = Math.min(1500 * 2 ** Math.max(0, attempt - 1), this.maxBackoffMs);
    const jitter = 0.5 + this.random();
    return Math.min(base * jitter, this.maxBackoffMs);
  }

  private async recordUsage(
    chunk: ChunkRecord,
    success: boolean,
    errorCode: string | null,
    meta: { requestBytes: number; elapsedMs: number; attempts: number },
  ): Promise<void> {
    const usage: UsageRecord = {
      jobId: this.job.id,
      provider: (chunk.provider ?? this.job.settings.provider) as ProviderId,
      model: chunk.model ?? 'unknown',
      chunkIndex: chunk.index,
      audioSeconds: chunk.duration,
      requestBytes: meta.requestBytes,
      elapsedMs: meta.elapsedMs,
      attempts: meta.attempts,
      success,
      errorCode,
      at: this.now(),
    };
    try {
      await this.store.addUsage(usage);
    } catch {
      // Usage tracking must never break transcription.
    }
  }

  async start(): Promise<{ job: TranscriptionJob; chunks: ChunkRecord[] }> {
    if (this.running) throw new Error('This runner is already running.');
    this.running = true;
    this.cancelled = false;
    this.fatal = false;

    const existing = await this.store.listChunks(this.job.id);
    const byIndex = new Map(existing.map((chunk) => [chunk.index, chunk]));
    this.chunks = this.plan.map(
      (planned) => byIndex.get(planned.index) ?? newChunk(this.job.id, planned, this.now()),
    );
    this.recount();

    this.job.status = 'processing';
    this.job.startedAt = this.job.startedAt ?? this.now();
    this.job.error = null;
    this.touch();
    await this.store.putJob({ ...this.job });
    await this.store.putChunks(this.chunks.filter((chunk) => chunk.status === 'pending'));
    this.emit();

    for (const chunk of this.chunks) {
      if (this.cancelled || this.fatal) break;
      if (chunk.status === 'completed') continue;
      await this.waitIfPaused();
      if (this.cancelled || this.fatal) break;
      await this.processChunk(chunk);
    }

    await this.finalize();
    this.running = false;
    return { job: { ...this.job }, chunks: this.currentChunks };
  }

  private async processChunk(chunk: ChunkRecord): Promise<void> {
    const planned = this.plan.find((entry) => entry.index === chunk.index);
    if (!planned) return;

    let audio: ChunkAudio;
    try {
      audio = await this.extractChunk(planned, this.abortController.signal);
    } catch (error) {
      if (this.cancelled) return;
      chunk.status = 'failed';
      chunk.error = {
        code: 'audio_extraction_failed',
        message: error instanceof Error ? error.message : 'Audio conversion failed.',
        retryable: error instanceof ChunkTooLargeError ? false : true,
      };
      chunk.updatedAt = this.now();
      this.recount();
      await this.store.putChunk(chunk);
      this.emit();
      return;
    }

    for (;;) {
      await this.waitIfPaused();
      if (this.cancelled) return;
      if (chunk.attempts >= this.maxAttempts) {
        chunk.status = 'failed';
        chunk.error = {
          code: 'attempt_limit_exceeded',
          message: `Gave up after ${chunk.attempts} attempts. Review the chunk and retry manually.`,
          retryable: true,
        };
        chunk.updatedAt = this.now();
        this.recount();
        await this.store.putChunk(chunk);
        this.emit();
        return;
      }

      chunk.attempts += 1;
      chunk.status = 'processing';
      chunk.provider = this.job.settings.provider;
      chunk.lastAttemptKey = createOpaqueId('att');
      chunk.updatedAt = this.now();
      await this.store.putChunk(chunk);
      this.emit();

      try {
        const result = await this.client.transcribe({
          provider: this.job.settings.provider,
          blob: audio.blob,
          filename: audio.filename,
          jobId: this.job.id,
          chunkId: chunk.id,
          idempotencyKey: chunk.lastAttemptKey,
          language: this.job.settings.language,
          signal: this.abortController.signal,
        });
        chunk.status = 'completed';
        chunk.text = result.text;
        chunk.segments = result.segments ?? null;
        chunk.model = result.model;
        chunk.error = null;
        chunk.unknownOutcome = false;
        chunk.updatedAt = this.now();
        this.recount();
        await this.store.putChunk(chunk);
        await this.recordUsage(chunk, true, null, result.meta);
        this.emit();
        return;
      } catch (error) {
        const apiError =
          error instanceof ApiError
            ? error
            : new ApiError(
                0,
                'provider_network_error',
                error instanceof Error ? error.message : 'Transcription failed.',
              );

        if (this.cancelled) {
          chunk.status = 'pending';
          chunk.error = null;
          chunk.updatedAt = this.now();
          await this.store.putChunk(chunk);
          return;
        }

        await this.recordUsage(chunk, false, apiError.code, {
          requestBytes: audio.blob.size,
          elapsedMs: 0,
          attempts: chunk.attempts,
        });

        if (apiError.possiblyProcessed) {
          chunk.status = 'unknown';
          chunk.unknownOutcome = true;
          chunk.error = {
            code: apiError.code,
            message:
              'The upload was interrupted after it left the browser. The provider may have processed it. Check before retrying to avoid a duplicate request.',
            retryable: true,
          };
          chunk.updatedAt = this.now();
          this.recount();
          await this.store.putChunk(chunk);
          this.emit();
          return;
        }

        if (apiError.status === 401 || apiError.code === 'provider_auth_failed') {
          this.fatal = true;
          this.job.error = {
            code: apiError.code,
            message: apiError.message,
            retryable: false,
          };
        }

        const canRetry =
          isRetryableError(apiError.code) && chunk.attempts < this.maxAttempts && !this.fatal;
        if (!canRetry) {
          chunk.status = 'failed';
          chunk.error = {
            code: apiError.code,
            message: apiError.message,
            retryable: isRetryableError(apiError.code),
          };
          chunk.updatedAt = this.now();
          this.recount();
          await this.store.putChunk(chunk);
          this.emit();
          if (this.fatal) {
            this.job.status = 'failed';
            this.job.error = {
              code: apiError.code,
              message: apiError.message,
              retryable: false,
            };
          }
          return;
        }

        const delay = this.delayFor(chunk.attempts, apiError.retryAfterSeconds);
        this.touch();
        await this.persistJob();
        await this.sleep(delay, this.abortController.signal);
        if (this.cancelled) return;
      }
    }
  }

  private async finalize(): Promise<void> {
    this.recount();
    const completed = this.chunks.filter(
      (chunk) => chunk.status === 'completed' && chunk.text !== null,
    );
    const existing = await this.store.getTranscript(this.job.id);

    if (completed.length > 0) {
      const merged = mergeTranscripts(
        completed.map((chunk) => ({
          index: chunk.index,
          text: chunk.text ?? '',
          ...(chunk.segments ? { segments: chunk.segments } : {}),
        })),
        { overlapSeconds: this.job.settings.overlapSeconds },
      );
      const transcript: TranscriptRecord = {
        jobId: this.job.id,
        verbatim: merged.text,
        editedVerbatim: existing?.editedVerbatim ?? null,
        clean: existing?.clean ?? null,
        cleanModel: existing?.cleanModel ?? null,
        cleanUpdatedAt: existing?.cleanUpdatedAt ?? null,
        mergeFlags: merged.flags,
        diagnostics: merged.diagnostics,
        updatedAt: this.now(),
      };
      await this.store.putTranscript(transcript);
      this.job.reviewChunks = merged.flags.length;
      if (!this.paused && !this.cancelled && !this.fatal) {
        this.job.status = merged.flags.length > 0 ? 'needs-review' : 'completed';
      }
    }

    if (this.paused) {
      this.job.status = 'paused';
    } else if (this.cancelled) {
      this.job.status = 'cancelled';
    } else if (this.fatal) {
      this.job.status = 'failed';
    } else if (this.job.failedChunks > 0) {
      this.job.status = 'failed';
    } else if (completed.length === 0) {
      this.job.status = 'failed';
      this.job.error = this.job.error ?? {
        code: 'no_chunks_completed',
        message: 'No chunks completed successfully.',
        retryable: true,
      };
    }

    if (this.job.status === 'completed' || this.job.status === 'needs-review') {
      this.job.error = null;
      this.job.finishedAt = this.now();
    }
    this.touch();
    await this.persistJob();
    this.emit();
  }

  /** Marks a failed/unknown chunk as pending so the next start() retries it. */
  async resetChunk(index: number): Promise<ChunkRecord | null> {
    const chunk = this.chunks.find((entry) => entry.index === index);
    if (!chunk) return null;
    chunk.status = 'pending';
    chunk.attempts = 0;
    chunk.error = null;
    chunk.unknownOutcome = false;
    chunk.updatedAt = this.now();
    this.recount();
    await this.store.putChunk(chunk);
    this.emit();
    return chunk;
  }
}

/**
 * Resets a single interrupted chunk so only that chunk is retried on the next
 * run. Completed chunks (and their transcripts) are left untouched. Returns the
 * updated chunk, or null when the chunk is missing or not in a retryable state.
 */
export async function resetChunk(
  store: JobStore,
  jobId: string,
  chunkIndex: number,
): Promise<ChunkRecord | null> {
  const chunks = await store.listChunks(jobId);
  const chunk = chunks.find((entry) => entry.index === chunkIndex);
  if (!chunk) return null;
  if (chunk.status !== 'failed' && chunk.status !== 'unknown' && chunk.status !== 'processing') {
    return null;
  }
  chunk.status = 'pending';
  chunk.attempts = 0;
  chunk.error = null;
  chunk.unknownOutcome = false;
  chunk.updatedAt = Date.now();
  await store.putChunk(chunk);
  return chunk;
}

/** Clears failure state on every failed chunk before a fresh run. */
export async function resetFailedChunks(store: JobStore, jobId: string): Promise<ChunkRecord[]> {
  const chunks = await store.listChunks(jobId);
  const reset = chunks.filter(
    (chunk) =>
      chunk.status === 'failed' || chunk.status === 'unknown' || chunk.status === 'processing',
  );
  for (const chunk of reset) {
    chunk.status = 'pending';
    chunk.attempts = 0;
    chunk.error = null;
    chunk.unknownOutcome = false;
    await store.putChunk(chunk);
  }
  return chunks;
}

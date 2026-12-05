import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDatabase, StorageQuotaError } from './database';
import type { ChunkRecord, TranscriptRecord, TranscriptionJob, UsageRecord } from '../jobs/types';

const openDatabases: AppDatabase[] = [];

async function open(): Promise<AppDatabase> {
  const db = await AppDatabase.open(`alt-test-${crypto.randomUUID()}`);
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
});

function job(id: string, createdAt = Date.now()): TranscriptionJob {
  return {
    id,
    createdAt,
    updatedAt: createdAt,
    status: 'queued',
    source: {
      name: 'lecture.mp3',
      size: 1000,
      lastModified: 1,
      mimeType: 'audio/mpeg',
      durationSeconds: 1800,
      hasVideo: false,
      extension: 'mp3',
      trackIndex: null,
      audioTracks: [],
      fingerprint: 'fp',
    },
    settings: {
      provider: 'cohere',
      chunkSeconds: 900,
      overlapSeconds: 8,
      audioProfile: 'mp3-48',
      language: 'ar',
      keepSourceCopy: true,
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

function chunk(jobId: string, index: number): ChunkRecord {
  return {
    id: `${jobId}-${index}`,
    jobId,
    index,
    start: index * 892,
    end: index * 892 + 900,
    duration: 900,
    status: 'pending',
    attempts: 0,
    provider: null,
    model: null,
    text: null,
    segments: null,
    error: null,
    unknownOutcome: false,
    lastAttemptKey: null,
    updatedAt: Date.now(),
  };
}

describe('IndexedDB persistence', () => {
  it('stores and reads jobs newest-first', async () => {
    const db = await open();
    await db.putJob(job('job_a', 1000));
    await db.putJob(job('job_b', 2000));
    const jobs = await db.listJobs();
    expect(jobs.map((record) => record.id)).toEqual(['job_b', 'job_a']);
    expect((await db.getJob('job_a'))?.source.name).toBe('lecture.mp3');
  });

  it('stores chunks and returns them ordered by index', async () => {
    const db = await open();
    await db.putChunks([chunk('job_a', 2), chunk('job_a', 0), chunk('job_a', 1)]);
    const chunks = await db.listChunks('job_a');
    expect(chunks.map((record) => record.index)).toEqual([0, 1, 2]);
    expect((await db.getChunk('job_a-1'))?.index).toBe(1);
  });

  it('persists transcripts separately from raw chunks', async () => {
    const db = await open();
    const transcript: TranscriptRecord = {
      jobId: 'job_a',
      verbatim: 'النص الأصلي',
      editedVerbatim: null,
      clean: 'النص المنظف',
      cleanModel: 'gemini-3.5-flash-lite',
      cleanUpdatedAt: 123,
      mergeFlags: [],
      diagnostics: [],
      updatedAt: 123,
    };
    await db.putTranscript(transcript);
    await db.putChunk({ ...chunk('job_a', 0), text: 'النص الأصلي', status: 'completed' });
    expect((await db.getTranscript('job_a'))?.clean).toBe('النص المنظف');
    expect((await db.getChunk('job_a-0'))?.text).toBe('النص الأصلي');
  });

  it('records usage entries', async () => {
    const db = await open();
    const usage: UsageRecord = {
      jobId: 'job_a',
      provider: 'cohere',
      model: 'cohere-transcribe-arabic-07-2026',
      chunkIndex: 0,
      audioSeconds: 900,
      requestBytes: 5_400_000,
      elapsedMs: 4200,
      attempts: 1,
      success: true,
      errorCode: null,
      at: 1,
    };
    await db.addUsage(usage);
    await db.addUsage({ ...usage, chunkIndex: 1, success: false, errorCode: 'provider_rate_limited' });
    const records = await db.listUsage('job_a');
    expect(records).toHaveLength(2);
    expect(records[0]?.success).toBe(true);
  });

  it('stores settings and optional source copies', async () => {
    const db = await open();
    await db.putSetting('app', { chunkSeconds: 600 });
    expect(await db.getSetting<{ chunkSeconds: number }>('app')).toEqual({ chunkSeconds: 600 });
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' });
    await db.putSourceFile({
      jobId: 'job_a',
      fingerprint: 'fp',
      name: 'lecture.mp3',
      size: 3,
      lastModified: 1,
      type: 'audio/mpeg',
      blob,
      savedAt: Date.now(),
    });
    expect((await db.getSourceFile('job_a'))?.blob.size).toBe(3);
  });

  it('deletes a job with all of its data', async () => {
    const db = await open();
    await db.putJob(job('job_a'));
    await db.putChunks([chunk('job_a', 0), chunk('job_a', 1)]);
    await db.putTranscript({
      jobId: 'job_a',
      verbatim: 'x',
      editedVerbatim: null,
      clean: null,
      cleanModel: null,
      cleanUpdatedAt: null,
      mergeFlags: [],
      diagnostics: [],
      updatedAt: 1,
    });
    await db.putSourceFile({
      jobId: 'job_a',
      fingerprint: 'fp',
      name: 'lecture.mp3',
      size: 3,
      lastModified: 1,
      type: 'audio/mpeg',
      blob: new Blob([new Uint8Array([1])]),
      savedAt: 1,
    });
    await db.deleteJob('job_a');
    expect(await db.getJob('job_a')).toBeUndefined();
    expect(await db.listChunks('job_a')).toEqual([]);
    expect(await db.getTranscript('job_a')).toBeUndefined();
    expect(await db.getSourceFile('job_a')).toBeUndefined();
  });

  it('exports and re-imports all local data', async () => {
    const db = await open();
    await db.putJob(job('job_a'));
    await db.putChunk({ id: 'job_a-0', jobId: 'job_a', index: 0, start: 0, end: 1, duration: 1, status: 'completed', attempts: 1, provider: 'cohere', model: 'm', text: '????', segments: null, error: null, unknownOutcome: false, lastAttemptKey: null, updatedAt: 1 });
    await db.putTranscript({ jobId: 'job_a', verbatim: '????', editedVerbatim: null, clean: null, cleanModel: null, cleanUpdatedAt: null, mergeFlags: [], diagnostics: [], updatedAt: 1 });
    await db.addUsage({ jobId: 'job_a', provider: 'cohere', model: 'm', chunkIndex: 0, audioSeconds: 1, requestBytes: 1, elapsedMs: 1, attempts: 1, success: true, errorCode: null, at: 1 });
    const backup = await db.exportAll();
    expect(backup.version).toBe(1);
    expect(backup.jobs).toHaveLength(1);
    expect(backup.chunks).toHaveLength(1);
    expect(backup.transcripts).toHaveLength(1);
    expect(backup.usage).toHaveLength(1);

    const db2 = await open();
    await db2.importAll(backup);
    expect(await db2.getJob('job_a')).toBeDefined();
    expect((await db2.getTranscript('job_a'))?.verbatim).toBe('????');
    expect(await db2.listUsage('job_a')).toHaveLength(1);
  });

  it('reports a quota error clearly', async () => {
    const db = await open();
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    await expect(db.putJob(job('job_q'))).rejects.toBeInstanceOf(StorageQuotaError);
    spy.mockRestore();
  });
});

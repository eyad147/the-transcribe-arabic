import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AppDatabase,
  DatabaseBlockedError,
  DB_VERSION,
  MIGRATIONS,
  MigrationError,
  SchemaDowngradeError,
  StorageQuotaError,
  openDatabase,
  validateMigrations,
} from './database';
import type { BackupData, Migration } from './database';
import type { ChunkRecord, TranscriptRecord, TranscriptionJob, UsageRecord } from '../jobs/types';

const openDatabases: AppDatabase[] = [];
const rawDatabases: IDBDatabase[] = [];

async function open(): Promise<AppDatabase> {
  const db = await AppDatabase.open(`alt-test-${crypto.randomUUID()}`);
  openDatabases.push(db);
  return db;
}

function databaseName(): string {
  return `alt-test-${crypto.randomUUID()}`;
}

async function openSchema(
  name: string,
  version: number,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<IDBDatabase> {
  const db = await openDatabase({ name, version, migrations });
  rawDatabases.push(db);
  return db;
}

function readAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const source = tx.objectStore(storeName).getAll();
    source.onsuccess = () => resolve(source.result as T[]);
    source.onerror = () => reject(source.error ?? new Error('IndexedDB read failed'));
  });
}

function writeRecord(db: IDBDatabase, storeName: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
  });
}

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close();
  for (const db of rawDatabases.splice(0)) db.close();
  vi.unstubAllGlobals();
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

function transcriptRecord(jobId: string): TranscriptRecord {
  return {
    jobId,
    verbatim: 'النص الأصلي',
    editedVerbatim: null,
    clean: null,
    cleanModel: null,
    cleanUpdatedAt: null,
    mergeFlags: [],
    diagnostics: [],
    updatedAt: 1,
  };
}

function usageRecord(jobId: string, chunkIndex = 0): UsageRecord {
  return {
    jobId,
    provider: 'cohere',
    model: 'cohere-transcribe-arabic-07-2026',
    chunkIndex,
    audioSeconds: 900,
    requestBytes: 5_400_000,
    elapsedMs: 4200,
    attempts: 1,
    success: true,
    errorCode: null,
    at: 1,
  };
}

function validBackup(): BackupData {
  return {
    version: 1,
    exportedAt: 1,
    jobs: [job('job_a')],
    chunks: [chunk('job_a', 0)],
    transcripts: [transcriptRecord('job_a')],
    usage: [usageRecord('job_a')],
    settings: [{ key: 'app', value: { chunkSeconds: 600 } }],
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
    await db.addUsage({
      ...usage,
      chunkIndex: 1,
      success: false,
      errorCode: 'provider_rate_limited',
    });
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
    await db.putChunk({
      id: 'job_a-0',
      jobId: 'job_a',
      index: 0,
      start: 0,
      end: 1,
      duration: 1,
      status: 'completed',
      attempts: 1,
      provider: 'cohere',
      model: 'm',
      text: '????',
      segments: null,
      error: null,
      unknownOutcome: false,
      lastAttemptKey: null,
      updatedAt: 1,
    });
    await db.putTranscript({
      jobId: 'job_a',
      verbatim: '????',
      editedVerbatim: null,
      clean: null,
      cleanModel: null,
      cleanUpdatedAt: null,
      mergeFlags: [],
      diagnostics: [],
      updatedAt: 1,
    });
    await db.addUsage({
      jobId: 'job_a',
      provider: 'cohere',
      model: 'm',
      chunkIndex: 0,
      audioSeconds: 1,
      requestBytes: 1,
      elapsedMs: 1,
      attempts: 1,
      success: true,
      errorCode: null,
      at: 1,
    });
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

function spyOnQuotaFailure(method: 'put' | 'add' | 'delete' | 'clear') {
  return vi.spyOn(IDBObjectStore.prototype, method as 'put').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
}

async function expectQuotaError(
  operation: () => Promise<void>,
  method: 'put' | 'add' | 'delete' | 'clear',
): Promise<void> {
  const spy = spyOnQuotaFailure(method);
  try {
    await expect(operation()).rejects.toBeInstanceOf(StorageQuotaError);
  } finally {
    spy.mockRestore();
  }
}

describe('quota error wrapping', () => {
  it('wraps quota failures for transcript, usage, and settings writes', async () => {
    const db = await open();
    await expectQuotaError(() => db.putTranscript(transcriptRecord('job_a')), 'put');
    await expectQuotaError(() => db.addUsage(usageRecord('job_a')), 'add');
    await expectQuotaError(() => db.putSetting('app', { chunkSeconds: 600 }), 'put');
  });

  it('wraps quota failures for source-file and job deletes', async () => {
    const db = await open();
    await expectQuotaError(() => db.deleteSourceFile('job_a'), 'delete');
    await expectQuotaError(() => db.deleteJob('job_a'), 'delete');
    await expectQuotaError(() => db.deleteAllJobs(), 'clear');
  });

  it('wraps quota failures during backup import', async () => {
    const db = await open();
    await expectQuotaError(() => db.importAll(validBackup()), 'clear');
  });
});

describe('backup validation', () => {
  it('rejects malformed backups before clearing stored data', async () => {
    const db = await open();
    await db.putJob(job('existing'));
    await db.putChunks([chunk('existing', 0)]);
    await db.putTranscript(transcriptRecord('existing'));

    const malformedBackups: Array<[string, unknown]> = [
      ['unsupported version', { ...validBackup(), version: 2 }],
      ['non-object payload', null],
      ['jobs collection not an array', { ...validBackup(), jobs: {} }],
      [
        'job record with unknown status',
        {
          ...validBackup(),
          jobs: [{ ...job('job_a'), status: 'bogus' }],
        },
      ],
      [
        'job record without source metadata',
        {
          ...validBackup(),
          jobs: [{ ...job('job_a'), source: null }],
        },
      ],
      [
        'chunk record with unknown status',
        {
          ...validBackup(),
          chunks: [{ ...chunk('job_a', 0), status: 'bogus' }],
        },
      ],
      [
        'chunk record with non-numeric index',
        {
          ...validBackup(),
          chunks: [{ ...chunk('job_a', 0), index: 'zero' }],
        },
      ],
      [
        'transcript record with non-text verbatim',
        {
          ...validBackup(),
          transcripts: [{ ...transcriptRecord('job_a'), verbatim: 42 }],
        },
      ],
      [
        'usage record with non-boolean success',
        {
          ...validBackup(),
          usage: [{ ...usageRecord('job_a'), success: 'yes' }],
        },
      ],
      [
        'settings record with empty key',
        {
          ...validBackup(),
          settings: [{ key: '', value: {} }],
        },
      ],
      [
        'app settings record with non-object value',
        {
          ...validBackup(),
          settings: [{ key: 'app', value: 'nope' }],
        },
      ],
    ];

    for (const [label, payload] of malformedBackups) {
      await expect(db.importAll(payload as BackupData), label).rejects.toThrow(/malformed/i);
      expect(await db.getJob('existing'), label).toBeDefined();
      expect(await db.listChunks('existing'), label).toHaveLength(1);
      expect(await db.getTranscript('existing'), label).toBeDefined();
    }
  });

  it('imports a valid backup and replaces existing local data', async () => {
    const db = await open();
    await db.putJob(job('existing'));
    await db.putTranscript(transcriptRecord('existing'));

    await db.importAll(validBackup());

    expect(await db.getJob('existing')).toBeUndefined();
    expect(await db.getTranscript('existing')).toBeUndefined();
    expect(await db.getJob('job_a')).toBeDefined();
    expect((await db.getTranscript('job_a'))?.verbatim).toBe('النص الأصلي');
    expect(await db.listUsage('job_a')).toHaveLength(1);
  });
});

describe('persistent storage', () => {
  it('returns the browser decision when persist is available', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', { storage: { persist } });
    await expect(AppDatabase.requestPersistentStorage()).resolves.toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('returns false when the request is denied or the API is missing', async () => {
    vi.stubGlobal('navigator', { storage: { persist: vi.fn().mockResolvedValue(false) } });
    await expect(AppDatabase.requestPersistentStorage()).resolves.toBe(false);

    vi.stubGlobal('navigator', {});
    await expect(AppDatabase.requestPersistentStorage()).resolves.toBe(false);
  });

  it('returns false instead of throwing when persist rejects', async () => {
    vi.stubGlobal('navigator', {
      storage: { persist: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    await expect(AppDatabase.requestPersistentStorage()).resolves.toBe(false);
  });
});

describe('IndexedDB schema migrations', () => {
  it('derives DB_VERSION from an append-only migration chain', () => {
    expect(MIGRATIONS.map((migration) => migration.version)).toEqual([1]);
    expect(DB_VERSION).toBe(MIGRATIONS[MIGRATIONS.length - 1]?.version);
  });

  it('preserves every record when reopening at the same version', async () => {
    const name = databaseName();
    const db = await AppDatabase.open(name);
    await db.putJob(job('job_a'));
    await db.putChunks([chunk('job_a', 0), chunk('job_a', 1)]);
    await db.putTranscript(transcriptRecord('job_a'));
    await db.addUsage(usageRecord('job_a'));
    await db.putSetting('app', { chunkSeconds: 600 });
    db.close();

    const reopened = await AppDatabase.open(name);
    openDatabases.push(reopened);
    expect(await reopened.getJob('job_a')).toBeDefined();
    expect(await reopened.listChunks('job_a')).toHaveLength(2);
    expect((await reopened.getTranscript('job_a'))?.verbatim).toBe('النص الأصلي');
    expect(await reopened.listUsage('job_a')).toHaveLength(1);
    expect(await reopened.getSetting('app')).toEqual({ chunkSeconds: 600 });
  });

  it('applies only migrations newer than the stored version, additively', async () => {
    const name = databaseName();
    const applied: number[] = [];
    const tracked: Migration[] = MIGRATIONS.map((migration) => ({
      ...migration,
      apply: (context) => {
        applied.push(migration.version);
        migration.apply(context);
      },
    }));

    const v1 = await openSchema(name, 1, tracked);
    await writeRecord(v1, 'jobs', job('job_a'));
    v1.close();

    const v2: Migration = {
      version: 2,
      description: 'test-only additive store',
      apply: ({ db }) => {
        applied.push(2);
        db.createObjectStore('migrationProbe', { keyPath: 'id' });
      },
    };

    const upgraded = await openSchema(name, 2, [...tracked, v2]);

    expect(applied).toEqual([1, 2]);
    expect(Array.from(upgraded.objectStoreNames)).toContain('migrationProbe');
    expect((await readAll<TranscriptionJob>(upgraded, 'jobs')).map((record) => record.id)).toEqual([
      'job_a',
    ]);
  });

  it('can re-run an additive migration without deleting stores or data', async () => {
    const name = databaseName();
    const rerunV1: Migration = {
      version: 2,
      description: 'test-only re-run of the v1 additive helpers',
      apply: (context) => {
        const initial = MIGRATIONS[0];
        if (!initial) throw new Error('missing v1 migration');
        initial.apply(context);
      },
    };

    const db = await openSchema(name, 2, [...MIGRATIONS, rerunV1]);
    await writeRecord(db, 'jobs', job('job_a'));

    expect(Array.from(db.objectStoreNames).sort()).toEqual([
      'chunks',
      'jobs',
      'settings',
      'sourceFiles',
      'transcripts',
      'usage',
    ]);
    expect((await readAll<TranscriptionJob>(db, 'jobs')).map((record) => record.id)).toEqual([
      'job_a',
    ]);
  });

  it('refuses to downgrade and leaves newer data readable', async () => {
    const name = databaseName();
    const v2: Migration = {
      version: 2,
      description: 'test-only additive store',
      apply: ({ db }) => {
        db.createObjectStore('migrationProbe', { keyPath: 'id' });
      },
    };
    const newer = await openSchema(name, 2, [...MIGRATIONS, v2]);
    await writeRecord(newer, 'jobs', job('job_newer'));
    newer.close();

    await expect(AppDatabase.open(name)).rejects.toBeInstanceOf(SchemaDowngradeError);

    const reopened = await openSchema(name, 2, [...MIGRATIONS, v2]);
    expect((await readAll<TranscriptionJob>(reopened, 'jobs')).map((record) => record.id)).toEqual([
      'job_newer',
    ]);
  });

  it('rolls back a failed migration and keeps the previous schema and data', async () => {
    const name = databaseName();
    const first = await AppDatabase.open(name);
    await first.putJob(job('job_a'));
    first.close();

    const failing: Migration = {
      version: 2,
      description: 'test-only failure',
      apply: ({ db }) => {
        db.createObjectStore('migrationProbe', { keyPath: 'id' });
        throw new Error('boom');
      },
    };

    await expect(
      openDatabase({ name, version: 2, migrations: [...MIGRATIONS, failing] }),
    ).rejects.toBeInstanceOf(MigrationError);

    const reopened = await openSchema(name, 1);
    expect(Array.from(reopened.objectStoreNames)).not.toContain('migrationProbe');
    expect((await readAll<TranscriptionJob>(reopened, 'jobs')).map((record) => record.id)).toEqual([
      'job_a',
    ]);
  });

  it('refuses a blocked upgrade and applies no schema change in the background', async () => {
    const name = databaseName();
    const blocker = await openSchema(name, 1);
    // Keep `blocker` open at v1 and attempt an additive upgrade on a second connection.
    const additiveV2: Migration = {
      version: 2,
      description: 'test-only additive store',
      apply: ({ db }) => {
        db.createObjectStore('migrationProbe', { keyPath: 'id' });
      },
    };

    let rejected: unknown;
    const pending = openSchema(name, 2, [...MIGRATIONS, additiveV2]).catch((error: unknown) => {
      rejected = error;
    });
    // Give the blocked request a chance to fire, then unblock it.
    await new Promise((resolve) => setTimeout(resolve, 25));
    blocker.close();
    await pending;

    expect(rejected).toBeInstanceOf(DatabaseBlockedError);

    // Even after the blocker closed, the rejected upgrade must not have run.
    const reopened = await openSchema(name, 1);
    expect(Array.from(reopened.objectStoreNames)).not.toContain('migrationProbe');
    expect(reopened.version).toBe(1);
  });

  it('rejects malformed chains and mismatched versions before opening', async () => {
    const migration = (version: number): Migration => ({
      version,
      description: 'test',
      apply: () => {},
    });

    expect(() => validateMigrations([])).toThrow(/at least one/i);
    expect(() => validateMigrations([migration(1.5)])).toThrow(/positive integers/i);
    expect(() => validateMigrations([migration(2), migration(2)])).toThrow(/strictly increasing/i);
    expect(() => validateMigrations([migration(2), migration(1)])).toThrow(/strictly increasing/i);

    // Versions must form one contiguous append-only chain starting at 1.
    expect(() => validateMigrations([migration(2)])).toThrow(
      /contiguous chain starting at version 1/i,
    );
    expect(() => validateMigrations([migration(1), migration(3)])).toThrow(
      /contiguous chain starting at version 1/i,
    );
    expect(() => validateMigrations([migration(1), migration(2), migration(4)])).toThrow(
      /contiguous chain starting at version 1/i,
    );

    await expect(
      openDatabase({ name: databaseName(), version: 2, migrations: MIGRATIONS }),
    ).rejects.toThrow(/newest migration is 1/);
    await expect(
      openDatabase({ name: databaseName(), version: 0, migrations: MIGRATIONS }),
    ).rejects.toThrow(/newest migration is 1/);
  });
});

import type { ChunkRecord, JobStore, TranscriptRecord, TranscriptionJob, UsageRecord } from '../jobs/types';

export type { JobStore };

/**
 * Minimal typed IndexedDB wrapper. Deliberately hand-rolled so the schema and
 * migrations are explicit and the bundle stays small.
 *
 * Schema v1:
 *   jobs          key id
 *   chunks        key id (jobId:index), index jobId
 *   transcripts   key jobId
 *   usage         key id (autoIncrement), index jobId
 *   settings      key key
 *   sourceFiles   key jobId (optional local copy for recovery)
 */
export const DB_NAME = 'arabic-lecture-transcriber';
export const DB_VERSION = 1;

export class StorageQuotaError extends Error {
  constructor(message = 'Browser storage is full. Delete old jobs or disable source-file copies.') {
    super(message);
    this.name = 'StorageQuotaError';
  }
}

function wrapError(error: unknown): never {
  if (error instanceof DOMException && (error.name === 'QuotaExceededError' || error.code === 22)) {
    throw new StorageQuotaError();
  }
  throw error instanceof Error ? error : new Error(String(error));
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export interface StoredSettings {
  key: 'app';
  value: Record<string, unknown>;
}

export interface SourceFileRecord {
  jobId: string;
  fingerprint: string;
  name: string;
  size: number;
  lastModified: number;
  type: string;
  blob: Blob;
  savedAt: number;
}

/** Export/import backup for transcript/job metadata (no source audio blobs). */
export interface BackupData {
  version: 1;
  exportedAt: number;
  jobs: TranscriptionJob[];
  chunks: ChunkRecord[];
  transcripts: TranscriptRecord[];
  usage: UsageRecord[];
  settings: StoredSettings[];
}

const BACKUP_STORES = ['jobs', 'chunks', 'transcripts', 'usage', 'settings'] as const;

export class AppDatabase implements JobStore {
  private constructor(private readonly db: IDBDatabase) {
    db.onversionchange = () => db.close();
  }

  static async open(name = DB_NAME): Promise<AppDatabase> {
    if (typeof indexedDB === 'undefined') {
      throw new Error('IndexedDB is not available in this browser.');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const openRequest = indexedDB.open(name, DB_VERSION);
      openRequest.onupgradeneeded = () => {
        const database = openRequest.result;
        const existing = new Set(Array.from(database.objectStoreNames));
        if (!existing.has('jobs')) {
          const jobs = database.createObjectStore('jobs', { keyPath: 'id' });
          jobs.createIndex('createdAt', 'createdAt');
          jobs.createIndex('status', 'status');
        }
        if (!existing.has('chunks')) {
          const chunks = database.createObjectStore('chunks', { keyPath: 'id' });
          chunks.createIndex('jobId', 'jobId');
          chunks.createIndex('jobId_index', ['jobId', 'index']);
        }
        if (!existing.has('transcripts')) {
          database.createObjectStore('transcripts', { keyPath: 'jobId' });
        }
        if (!existing.has('usage')) {
          const usage = database.createObjectStore('usage', { keyPath: 'id', autoIncrement: true });
          usage.createIndex('jobId', 'jobId');
          usage.createIndex('at', 'at');
        }
        if (!existing.has('settings')) {
          database.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!existing.has('sourceFiles')) {
          database.createObjectStore('sourceFiles', { keyPath: 'jobId' });
        }
      };
      openRequest.onsuccess = () => resolve(openRequest.result);
      openRequest.onerror = () => reject(openRequest.error ?? new Error('Could not open IndexedDB'));
    });
    return new AppDatabase(db);
  }

  close(): void {
    this.db.close();
  }

  async putJob(job: TranscriptionJob): Promise<void> {
    try {
      const tx = this.db.transaction('jobs', 'readwrite');
      tx.objectStore('jobs').put(job);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async getJob(id: string): Promise<TranscriptionJob | undefined> {
    const tx = this.db.transaction('jobs', 'readonly');
    return request<TranscriptionJob | undefined>(tx.objectStore('jobs').get(id));
  }

  async listJobs(): Promise<TranscriptionJob[]> {
    const tx = this.db.transaction('jobs', 'readonly');
    const jobs = await request<TranscriptionJob[]>(tx.objectStore('jobs').getAll());
    return jobs.sort((a, b) => b.createdAt - a.createdAt);
  }

  async putChunk(chunk: ChunkRecord): Promise<void> {
    try {
      const tx = this.db.transaction('chunks', 'readwrite');
      tx.objectStore('chunks').put(chunk);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async putChunks(chunks: ChunkRecord[]): Promise<void> {
    try {
      const tx = this.db.transaction('chunks', 'readwrite');
      const store = tx.objectStore('chunks');
      for (const chunk of chunks) store.put(chunk);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async getChunk(id: string): Promise<ChunkRecord | undefined> {
    const tx = this.db.transaction('chunks', 'readonly');
    return request<ChunkRecord | undefined>(tx.objectStore('chunks').get(id));
  }

  async listChunks(jobId: string): Promise<ChunkRecord[]> {
    const tx = this.db.transaction('chunks', 'readonly');
    const index = tx.objectStore('chunks').index('jobId');
    const chunks = await request<ChunkRecord[]>(index.getAll(jobId));
    return chunks.sort((a, b) => a.index - b.index);
  }

  async putTranscript(transcript: TranscriptRecord): Promise<void> {
    const tx = this.db.transaction('transcripts', 'readwrite');
    tx.objectStore('transcripts').put(transcript);
    await transactionDone(tx);
  }

  async getTranscript(jobId: string): Promise<TranscriptRecord | undefined> {
    const tx = this.db.transaction('transcripts', 'readonly');
    return request<TranscriptRecord | undefined>(tx.objectStore('transcripts').get(jobId));
  }

  async addUsage(usage: UsageRecord): Promise<void> {
    const tx = this.db.transaction('usage', 'readwrite');
    tx.objectStore('usage').add(usage);
    await transactionDone(tx);
  }

  async listUsage(jobId?: string): Promise<UsageRecord[]> {
    const tx = this.db.transaction('usage', 'readonly');
    const store = tx.objectStore('usage');
    const records = jobId
      ? await request<UsageRecord[]>(store.index('jobId').getAll(jobId))
      : await request<UsageRecord[]>(store.getAll());
    return records.sort((a, b) => a.at - b.at);
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    const tx = this.db.transaction('settings', 'readonly');
    const record = await request<StoredSettings | undefined>(tx.objectStore('settings').get(key));
    return record?.value as T | undefined;
  }

  async putSetting(key: string, value: unknown): Promise<void> {
    const tx = this.db.transaction('settings', 'readwrite');
    tx.objectStore('settings').put({ key, value });
    await transactionDone(tx);
  }

  async putSourceFile(record: SourceFileRecord): Promise<void> {
    try {
      const tx = this.db.transaction('sourceFiles', 'readwrite');
      tx.objectStore('sourceFiles').put(record);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async getSourceFile(jobId: string): Promise<SourceFileRecord | undefined> {
    const tx = this.db.transaction('sourceFiles', 'readonly');
    return request<SourceFileRecord | undefined>(tx.objectStore('sourceFiles').get(jobId));
  }

  async deleteSourceFile(jobId: string): Promise<void> {
    const tx = this.db.transaction('sourceFiles', 'readwrite');
    tx.objectStore('sourceFiles').delete(jobId);
    await transactionDone(tx);
  }

  async deleteJob(jobId: string): Promise<void> {
    const tx = this.db.transaction(['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'], 'readwrite');
    tx.objectStore('jobs').delete(jobId);
    tx.objectStore('transcripts').delete(jobId);
    tx.objectStore('sourceFiles').delete(jobId);
    const chunkIndex = tx.objectStore('chunks').index('jobId');
    const chunkKeys = await request<IDBValidKey[]>(chunkIndex.getAllKeys(jobId));
    for (const key of chunkKeys) tx.objectStore('chunks').delete(key);
    const usageIndex = tx.objectStore('usage').index('jobId');
    const usageKeys = await request<IDBValidKey[]>(usageIndex.getAllKeys(jobId));
    for (const key of usageKeys) tx.objectStore('usage').delete(key);
    await transactionDone(tx);
  }

  async deleteAllJobs(): Promise<void> {
    const tx = this.db.transaction(['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'], 'readwrite');
    for (const name of ['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'] as const) {
      tx.objectStore(name).clear();
    }
    await transactionDone(tx);
  }

  async exportAll(): Promise<BackupData> {
    const tx = this.db.transaction([...BACKUP_STORES], 'readonly');
    const [jobs, chunks, transcripts, usage, settings] = await Promise.all([
      request<TranscriptionJob[]>(tx.objectStore('jobs').getAll()),
      request<ChunkRecord[]>(tx.objectStore('chunks').getAll()),
      request<TranscriptRecord[]>(tx.objectStore('transcripts').getAll()),
      request<UsageRecord[]>(tx.objectStore('usage').getAll()),
      request<StoredSettings[]>(tx.objectStore('settings').getAll()),
    ]);
    return { version: 1, exportedAt: Date.now(), jobs, chunks, transcripts, usage, settings };
  }

  async importAll(data: BackupData): Promise<void> {
    if (!data || data.version !== 1) throw new Error('Unsupported or malformed backup file.');
    const tx = this.db.transaction([...BACKUP_STORES], 'readwrite');
    for (const name of BACKUP_STORES) tx.objectStore(name).clear();
    for (const job of data.jobs ?? []) tx.objectStore('jobs').put(job);
    for (const chunk of data.chunks ?? []) tx.objectStore('chunks').put(chunk);
    for (const transcript of data.transcripts ?? []) tx.objectStore('transcripts').put(transcript);
    for (const usage of data.usage ?? []) tx.objectStore('usage').put(usage);
    for (const setting of data.settings ?? []) tx.objectStore('settings').put(setting);
    await transactionDone(tx);
  }

  /** Rough storage estimate when the browser exposes it. */
  static async estimate(): Promise<{ usage: number; quota: number } | null> {
    if (!navigator.storage?.estimate) return null;
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
  }
}

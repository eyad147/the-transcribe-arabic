import { isProviderId } from '@alt/shared';
import type {
  ChunkRecord,
  JobStore,
  TranscriptRecord,
  TranscriptionJob,
  UsageRecord,
} from '../jobs/types';

export type { JobStore };

/**
 * Minimal typed IndexedDB wrapper. Deliberately hand-rolled so the schema and
 * migrations are explicit and the bundle stays small.
 *
 * Schema v1:
 *   jobs          key id; indexes createdAt, status
 *   chunks        key id (jobId:index); indexes jobId, jobId_index
 *   transcripts   key jobId
 *   usage         key id (autoIncrement); indexes jobId, at
 *   settings      key key
 *   sourceFiles   key jobId (optional local copy for recovery)
 *
 * Migration policy (enforced by `openDatabase`):
 *   1. Versions only increase, in one contiguous append-only chain `1, 2, 3, ...`
 *      (`validateMigrations` rejects empty, non-integer, duplicate, out-of-order,
 *      or skipped versions). `DB_VERSION` is derived from the newest entry in
 *      `MIGRATIONS`, so the constant cannot drift away from the chain.
 *   2. Each version has exactly one migration. Migrations run in ascending order
 *      inside the single `versionchange` transaction that IndexedDB opens for
 *      `onupgradeneeded`; they must be synchronous, as the spec requires. Only
 *      entries newer than `oldVersion` run; already-applied migrations never re-run.
 *   3. Migrations are additive. They may create stores/indexes or backfill
 *      fields, but must never delete a store, an index, or a record, and must
 *      never call `clear()`. Existing rows are preserved as they are.
 *   4. Downgrades are refused. Opening a database written by a newer build
 *      raises `SchemaDowngradeError` and leaves the stored data untouched. The
 *      app never calls `indexedDB.deleteDatabase()` or recreates stores to
 *      "fix" a version mismatch; the user loads the newer build instead. There
 *      is no destructive `down()`; rolling back uses a new additive migration.
 *   5. A migration that throws aborts the versionchange transaction, so
 *      IndexedDB rolls the whole upgrade back and the previous schema and data
 *      remain readable. If an upgrade was already reported as failed (for
 *      example a blocked upgrade that only became possible later), the
 *      versionchange transaction is aborted so no change applies in background.
 *   6. Schema helpers are idempotent (`if (!contains)`), so a migration may
 *      safely run against a database that already contains some of its stores
 *      or indexes (for example when two versions share a helper) without
 *      throwing or replacing data.
 */
export const DB_NAME = 'arabic-lecture-transcriber';

export class StorageQuotaError extends Error {
  constructor(message = 'Browser storage is full. Delete old jobs or disable source-file copies.') {
    super(message);
    this.name = 'StorageQuotaError';
  }
}

export class SchemaDowngradeError extends Error {
  constructor(readonly supportedVersion: number) {
    super(
      `This browser holds data from a newer version of the app; this build can open schema up to version ${supportedVersion}. ` +
        'The stored data was left untouched. No destructive downgrade was attempted; reload the newer version of the app to open it.',
    );
    this.name = 'SchemaDowngradeError';
  }
}

export class DatabaseBlockedError extends Error {
  constructor(name: string) {
    super(
      `IndexedDB database "${name}" is open in another tab or window, so its schema cannot be upgraded. ` +
        'Close the other tabs and reload. No data was changed.',
    );
    this.name = 'DatabaseBlockedError';
  }
}

export class MigrationError extends Error {
  constructor(
    readonly version: number,
    cause: unknown,
  ) {
    super(
      `IndexedDB migration to schema version ${version} failed. The upgrade was rolled back and existing data was preserved.`,
      { cause },
    );
    this.name = 'MigrationError';
  }
}

export interface MigrationContext {
  readonly db: IDBDatabase;
  /** The `versionchange` transaction; null only when invoked outside an upgrade. */
  readonly transaction: IDBTransaction | null;
  readonly oldVersion: number;
  readonly newVersion: number;
}

export interface Migration {
  readonly version: number;
  readonly description: string;
  /** Synchronous by IndexedDB rule: the upgrade transaction cannot await. */
  apply(context: MigrationContext): void;
}

interface IndexDefinition {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly options?: IDBIndexParameters;
}

interface StoreDefinition {
  readonly name: string;
  readonly options: IDBObjectStoreParameters;
  readonly indexes?: readonly IndexDefinition[];
}

/** Create a store/index only when it is absent; never replaces existing ones. */
function ensureStore(context: MigrationContext, definition: StoreDefinition): IDBObjectStore {
  const { db, transaction } = context;
  const store = db.objectStoreNames.contains(definition.name)
    ? transaction?.objectStore(definition.name)
    : db.createObjectStore(definition.name, definition.options);
  if (!store) {
    throw new Error(`Cannot access object store "${definition.name}" during migration.`);
  }
  for (const index of definition.indexes ?? []) {
    if (!store.indexNames.contains(index.name)) {
      store.createIndex(index.name, index.keyPath, index.options);
    }
  }
  return store;
}

function createInitialSchema(context: MigrationContext): void {
  ensureStore(context, {
    name: 'jobs',
    options: { keyPath: 'id' },
    indexes: [
      { name: 'createdAt', keyPath: 'createdAt' },
      { name: 'status', keyPath: 'status' },
    ],
  });
  ensureStore(context, {
    name: 'chunks',
    options: { keyPath: 'id' },
    indexes: [
      { name: 'jobId', keyPath: 'jobId' },
      { name: 'jobId_index', keyPath: ['jobId', 'index'] },
    ],
  });
  ensureStore(context, { name: 'transcripts', options: { keyPath: 'jobId' } });
  ensureStore(context, {
    name: 'usage',
    options: { keyPath: 'id', autoIncrement: true },
    indexes: [
      { name: 'jobId', keyPath: 'jobId' },
      { name: 'at', keyPath: 'at' },
    ],
  });
  ensureStore(context, { name: 'settings', options: { keyPath: 'key' } });
  ensureStore(context, { name: 'sourceFiles', options: { keyPath: 'jobId' } });
}

/**
 * Ordered, append-only chain. Add a new entry with the next integer version and
 * keep every earlier entry unchanged; never renumber or remove one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    description: 'Create jobs, chunks, transcripts, usage, settings, and sourceFiles stores',
    apply: createInitialSchema,
  },
];

export const DB_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

/** Fail fast on a malformed chain instead of opening a database half-way. */
export function validateMigrations(migrations: readonly Migration[]): void {
  if (migrations.length === 0) {
    throw new Error('At least one IndexedDB migration is required.');
  }
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      throw new Error(
        `IndexedDB migration versions must be positive integers; got ${String(migration.version)}.`,
      );
    }
    if (migration.version <= previous) {
      throw new Error(
        `IndexedDB migrations must be strictly increasing; version ${migration.version} follows ${previous}.`,
      );
    }
    previous = migration.version;
  }
  // Versions form one contiguous append-only chain: 1, 2, 3, ... .
  // Renumbering or skipping a version would silently skip schema steps for
  // databases that never ran them, so it is rejected up front.
  previous = 0;
  for (const migration of migrations) {
    if (migration.version !== previous + 1) {
      throw new Error(
        `IndexedDB migrations must be a contiguous chain starting at version 1; ` +
          `expected version ${previous + 1}, got ${migration.version}.`,
      );
    }
    previous = migration.version;
  }
}

export interface OpenDatabaseOptions {
  readonly name?: string;
  /** Defaults to the newest migration version. */
  readonly version?: number;
  readonly migrations?: readonly Migration[];
}

/**
 * Opens (and, when needed, upgrades) the database. Exposed so tests can drive
 * the chain with synthetic versions; the app calls `AppDatabase.open`.
 */
export async function openDatabase(options: OpenDatabaseOptions = {}): Promise<IDBDatabase> {
  const migrations = options.migrations ?? MIGRATIONS;
  const name = options.name ?? DB_NAME;
  const version = options.version ?? migrations[migrations.length - 1]?.version ?? 0;
  validateMigrations(migrations);

  const newest = migrations[migrations.length - 1]?.version ?? 0;
  if (version !== newest) {
    throw new Error(
      `Refusing to open IndexedDB at version ${version}: the newest migration is ${newest}. ` +
        'Append a migration instead of opening an older version.',
    );
  }
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is not available in this browser.');
  }

  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    let openRequest: IDBOpenDBRequest;
    try {
      openRequest = indexedDB.open(name, version);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    openRequest.onupgradeneeded = (event) => {
      const oldVersion = event.oldVersion;
      // The caller was already told this open failed (for example a blocked
      // upgrade that only became possible after another connection closed, or
      // an earlier error). Abort the versionchange transaction so no schema
      // change is applied in the background for a rejected request.
      if (settled) {
        try {
          openRequest.transaction?.abort();
        } catch {
          // Already finished/aborted; nothing to roll back.
        }
        return;
      }
      let runningVersion = oldVersion;
      try {
        for (const migration of migrations) {
          if (migration.version <= oldVersion) continue;
          runningVersion = migration.version;
          migration.apply({
            db: openRequest.result,
            transaction: openRequest.transaction,
            oldVersion,
            newVersion: version,
          });
        }
      } catch (error) {
        // Abort explicitly so the versionchange transaction (and with it the
        // whole upgrade) rolls back, leaving the old schema and data intact.
        try {
          openRequest.transaction?.abort();
        } catch {
          // Already finished/aborted; nothing else to roll back.
        }
        fail(new MigrationError(runningVersion, error));
      }
    };
    openRequest.onblocked = () => {
      // Another connection kept the old version open. The request may still
      // complete later; close that connection if it does.
      fail(new DatabaseBlockedError(name));
    };
    openRequest.onsuccess = () => {
      if (settled) {
        openRequest.result.close();
        return;
      }
      settled = true;
      resolve(openRequest.result);
    };
    openRequest.onerror = () => {
      const error = openRequest.error;
      if (error?.name === 'VersionError') {
        fail(new SchemaDowngradeError(version));
        return;
      }
      fail(error ?? new Error('Could not open IndexedDB'));
    };
  });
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

const JOB_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  'processing',
  'paused',
  'completed',
  'failed',
  'cancelled',
  'needs-review',
]);

const CHUNK_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'processing',
  'completed',
  'failed',
  'unknown',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function malformed(path: string, expectation: string): never {
  throw new Error(`Backup file is malformed: ${path} ${expectation}.`);
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) malformed(path, 'must be an object');
  return value;
}

function expectArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) malformed(path, 'must be an array');
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== 'string') malformed(path, 'must be a string');
  return value;
}

function expectNonEmptyString(value: unknown, path: string): string {
  const text = expectString(value, path);
  if (text.trim().length === 0) malformed(path, 'must be a non-empty string');
  return text;
}

function expectNullableString(value: unknown, path: string): void {
  if (value !== null && typeof value !== 'string') malformed(path, 'must be a string or null');
}

function expectNumber(value: unknown, path: string): number {
  if (!isFiniteNumber(value)) malformed(path, 'must be a finite number');
  return value;
}

function expectNullableNumber(value: unknown, path: string): void {
  if (value !== null && !isFiniteNumber(value)) malformed(path, 'must be a number or null');
}

function expectBoolean(value: unknown, path: string): void {
  if (typeof value !== 'boolean') malformed(path, 'must be a boolean');
}

function expectProvider(value: unknown, path: string): void {
  if (!isProviderId(value)) malformed(path, 'must be a known provider');
}

function assertJobError(value: unknown, path: string): void {
  if (value === null) return;
  const record = expectObject(value, path);
  expectNonEmptyString(record.code, `${path}.code`);
  expectString(record.message, `${path}.message`);
  expectBoolean(record.retryable, `${path}.retryable`);
}

function assertJob(value: unknown, path: string): void {
  const record = expectObject(value, path);
  expectNonEmptyString(record.id, `${path}.id`);
  expectNumber(record.createdAt, `${path}.createdAt`);
  expectNumber(record.updatedAt, `${path}.updatedAt`);
  if (typeof record.status !== 'string' || !JOB_STATUSES.has(record.status)) {
    malformed(`${path}.status`, 'must be a known job status');
  }
  const source = expectObject(record.source, `${path}.source`);
  expectNonEmptyString(source.name, `${path}.source.name`);
  expectNumber(source.size, `${path}.source.size`);
  expectNumber(source.lastModified, `${path}.source.lastModified`);
  expectString(source.mimeType, `${path}.source.mimeType`);
  expectNumber(source.durationSeconds, `${path}.source.durationSeconds`);
  expectBoolean(source.hasVideo, `${path}.source.hasVideo`);
  expectString(source.extension, `${path}.source.extension`);
  expectNullableNumber(source.trackIndex, `${path}.source.trackIndex`);
  expectArray(source.audioTracks, `${path}.source.audioTracks`);
  expectString(source.fingerprint, `${path}.source.fingerprint`);
  const settings = expectObject(record.settings, `${path}.settings`);
  expectProvider(settings.provider, `${path}.settings.provider`);
  expectNumber(settings.chunkSeconds, `${path}.settings.chunkSeconds`);
  expectNumber(settings.overlapSeconds, `${path}.settings.overlapSeconds`);
  expectString(settings.audioProfile, `${path}.settings.audioProfile`);
  expectString(settings.language, `${path}.settings.language`);
  expectBoolean(settings.keepSourceCopy, `${path}.settings.keepSourceCopy`);
  expectNumber(record.chunkCount, `${path}.chunkCount`);
  expectNumber(record.completedChunks, `${path}.completedChunks`);
  expectNumber(record.failedChunks, `${path}.failedChunks`);
  expectNumber(record.reviewChunks, `${path}.reviewChunks`);
  assertJobError(record.error, `${path}.error`);
  expectNullableNumber(record.startedAt, `${path}.startedAt`);
  expectNullableNumber(record.finishedAt, `${path}.finishedAt`);
}

function assertChunk(value: unknown, path: string): void {
  const record = expectObject(value, path);
  expectNonEmptyString(record.id, `${path}.id`);
  expectNonEmptyString(record.jobId, `${path}.jobId`);
  expectNumber(record.index, `${path}.index`);
  expectNumber(record.start, `${path}.start`);
  expectNumber(record.end, `${path}.end`);
  expectNumber(record.duration, `${path}.duration`);
  if (typeof record.status !== 'string' || !CHUNK_STATUSES.has(record.status)) {
    malformed(`${path}.status`, 'must be a known chunk status');
  }
  expectNumber(record.attempts, `${path}.attempts`);
  if (record.provider !== null) expectProvider(record.provider, `${path}.provider`);
  expectNullableString(record.model, `${path}.model`);
  expectNullableString(record.text, `${path}.text`);
  if (record.segments !== null && !Array.isArray(record.segments)) {
    malformed(`${path}.segments`, 'must be an array or null');
  }
  assertJobError(record.error, `${path}.error`);
  expectBoolean(record.unknownOutcome, `${path}.unknownOutcome`);
  expectNullableString(record.lastAttemptKey, `${path}.lastAttemptKey`);
  expectNumber(record.updatedAt, `${path}.updatedAt`);
}

function assertTranscript(value: unknown, path: string): void {
  const record = expectObject(value, path);
  expectNonEmptyString(record.jobId, `${path}.jobId`);
  expectString(record.verbatim, `${path}.verbatim`);
  expectNullableString(record.editedVerbatim, `${path}.editedVerbatim`);
  expectNullableString(record.clean, `${path}.clean`);
  expectNullableString(record.cleanModel, `${path}.cleanModel`);
  expectNullableNumber(record.cleanUpdatedAt, `${path}.cleanUpdatedAt`);
  expectArray(record.mergeFlags, `${path}.mergeFlags`);
  expectArray(record.diagnostics, `${path}.diagnostics`);
  expectNumber(record.updatedAt, `${path}.updatedAt`);
}

function assertUsage(value: unknown, path: string): void {
  const record = expectObject(value, path);
  if (record.id !== undefined) expectNumber(record.id, `${path}.id`);
  expectNonEmptyString(record.jobId, `${path}.jobId`);
  expectProvider(record.provider, `${path}.provider`);
  expectString(record.model, `${path}.model`);
  expectNumber(record.chunkIndex, `${path}.chunkIndex`);
  expectNumber(record.audioSeconds, `${path}.audioSeconds`);
  expectNumber(record.requestBytes, `${path}.requestBytes`);
  expectNumber(record.elapsedMs, `${path}.elapsedMs`);
  expectNumber(record.attempts, `${path}.attempts`);
  expectBoolean(record.success, `${path}.success`);
  expectNullableString(record.errorCode, `${path}.errorCode`);
  expectNumber(record.at, `${path}.at`);
}

function assertSetting(value: unknown, path: string): void {
  const record = expectObject(value, path);
  const key = expectNonEmptyString(record.key, `${path}.key`);
  if (!('value' in record) || record.value === undefined) {
    malformed(`${path}.value`, 'must be present');
  }
  if (key === 'app' && !isPlainObject(record.value)) {
    malformed(`${path}.value`, 'must be an object for app settings');
  }
}

function assertBackup(data: unknown): asserts data is BackupData {
  if (!isPlainObject(data) || data.version !== 1) {
    throw new Error('Unsupported or malformed backup file.');
  }
  expectNumber(data.exportedAt, 'backup.exportedAt');
  expectArray(data.jobs, 'backup.jobs').forEach((record, index) =>
    assertJob(record, `backup.jobs[${index}]`),
  );
  expectArray(data.chunks, 'backup.chunks').forEach((record, index) =>
    assertChunk(record, `backup.chunks[${index}]`),
  );
  expectArray(data.transcripts, 'backup.transcripts').forEach((record, index) =>
    assertTranscript(record, `backup.transcripts[${index}]`),
  );
  expectArray(data.usage, 'backup.usage').forEach((record, index) =>
    assertUsage(record, `backup.usage[${index}]`),
  );
  expectArray(data.settings, 'backup.settings').forEach((record, index) =>
    assertSetting(record, `backup.settings[${index}]`),
  );
}

export class AppDatabase implements JobStore {
  private constructor(private readonly db: IDBDatabase) {
    db.onversionchange = () => db.close();
  }

  static async open(name = DB_NAME): Promise<AppDatabase> {
    const db = await openDatabase({ name });
    void AppDatabase.requestPersistentStorage();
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
    try {
      const tx = this.db.transaction('transcripts', 'readwrite');
      tx.objectStore('transcripts').put(transcript);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async getTranscript(jobId: string): Promise<TranscriptRecord | undefined> {
    const tx = this.db.transaction('transcripts', 'readonly');
    return request<TranscriptRecord | undefined>(tx.objectStore('transcripts').get(jobId));
  }

  async addUsage(usage: UsageRecord): Promise<void> {
    try {
      const tx = this.db.transaction('usage', 'readwrite');
      tx.objectStore('usage').add(usage);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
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
    try {
      const tx = this.db.transaction('settings', 'readwrite');
      tx.objectStore('settings').put({ key, value });
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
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
    try {
      const tx = this.db.transaction('sourceFiles', 'readwrite');
      tx.objectStore('sourceFiles').delete(jobId);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  async deleteJob(jobId: string): Promise<void> {
    try {
      const tx = this.db.transaction(
        ['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'],
        'readwrite',
      );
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
    } catch (error) {
      wrapError(error);
    }
  }

  async deleteAllJobs(): Promise<void> {
    try {
      const tx = this.db.transaction(
        ['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'],
        'readwrite',
      );
      for (const name of ['jobs', 'chunks', 'transcripts', 'usage', 'sourceFiles'] as const) {
        tx.objectStore(name).clear();
      }
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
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
    assertBackup(data);
    try {
      const tx = this.db.transaction([...BACKUP_STORES], 'readwrite');
      for (const name of BACKUP_STORES) tx.objectStore(name).clear();
      for (const job of data.jobs) tx.objectStore('jobs').put(job);
      for (const chunk of data.chunks) tx.objectStore('chunks').put(chunk);
      for (const transcript of data.transcripts) tx.objectStore('transcripts').put(transcript);
      for (const usage of data.usage) tx.objectStore('usage').put(usage);
      for (const setting of data.settings) tx.objectStore('settings').put(setting);
      await transactionDone(tx);
    } catch (error) {
      wrapError(error);
    }
  }

  /**
   * Asks the browser to keep this origin's data (transcripts and optional
   * recording copies) out of automatic eviction. Returns false when the API is
   * unavailable, the request is denied, or the browser throws.
   */
  static async requestPersistentStorage(): Promise<boolean> {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  /** Rough storage estimate when the browser exposes it. */
  static async estimate(): Promise<{ usage: number; quota: number } | null> {
    if (!navigator.storage?.estimate) return null;
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
  }
}

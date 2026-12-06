import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_MOCK_TRANSCRIBE_TEXT, installApiMocks } from './helpers/api-mocks';

const WORKER_URL = 'http://127.0.0.1:8787';
const JOB_ID = 'job_e2e_recovery_0001';
const SOURCE_NAME = 'recovery-lecture.wav';
const FINGERPRINT = 'e2e-recovery-fingerprint';
const CHUNK_COUNT = 3;
const AUDIO_SECONDS = 3;

/**
 * Synthetic Arabic text that is already stored for chunks marked completed
 * before the simulated interruption. No real recording or provider output.
 */
const SEEDED_TEXTS = [
  'الجزء الأول المحفوظ مسبقاً من محاضرة تجريبية عن الموجات الصوتية.',
  'الجزء الثاني المحفوظ مسبقاً من محاضرة تجريبية عن ترددات الصوت.',
];

interface SeedOptions {
  jobStatus: 'paused' | 'processing';
  completedIndexes: number[];
}

interface SeedPayload {
  jobId: string;
  sourceName: string;
  fingerprint: string;
  audioBase64: string;
  audioBytes: number;
  audioSeconds: number;
  chunkCount: number;
  jobStatus: 'paused' | 'processing';
  completedIndexes: number[];
  seededTexts: string[];
}

interface StoredChunkRow {
  index: number;
  status: string;
  text: string | null;
  attempts: number;
  provider: string | null;
}

/** Minimal valid PCM mono 16 kHz WAV (silent); only a small recovery fixture. */
function buildSyntheticWav(seconds = AUDIO_SECONDS, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const sampleBytes = 2;
  const dataSize = seconds * sampleRate * numChannels * sampleBytes;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * sampleBytes, 28);
  buffer.writeUInt16LE(numChannels * sampleBytes, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('input[type="url"]').fill(WORKER_URL);
  await page.locator('input[type="password"]').fill('e2e-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /New recording/i })).toBeVisible();
}

/**
 * Seeds a partially finished job directly into IndexedDB, as if a previous
 * browser session had completed some chunks and then closed mid-job. The stored
 * source copy lets the app recover without asking the user to reselect a file.
 */
async function seedRecoveryJob(page: Page, options: SeedOptions): Promise<void> {
  const wav = buildSyntheticWav();
  const payload: SeedPayload = {
    jobId: JOB_ID,
    sourceName: SOURCE_NAME,
    fingerprint: FINGERPRINT,
    audioBase64: wav.toString('base64'),
    audioBytes: wav.byteLength,
    audioSeconds: AUDIO_SECONDS,
    chunkCount: CHUNK_COUNT,
    jobStatus: options.jobStatus,
    completedIndexes: options.completedIndexes,
    seededTexts: SEEDED_TEXTS,
  };

  await page.evaluate(async (input) => {
    const openDatabase = (): Promise<IDBDatabase> =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('arabic-lecture-transcriber', 1);
        request.onupgradeneeded = () => {
          // Mirrors the app schema so seeding works even against a fresh origin.
          const database = request.result;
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
            const usage = database.createObjectStore('usage', {
              keyPath: 'id',
              autoIncrement: true,
            });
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
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB'));
      });

    const database = await openDatabase();
    const now = Date.now();
    const audio = Uint8Array.from(atob(input.audioBase64), (char) => char.charCodeAt(0));

    const job = {
      id: input.jobId,
      createdAt: now - 60_000,
      updatedAt: now - 1_000,
      status: input.jobStatus,
      source: {
        name: input.sourceName,
        size: input.audioBytes,
        lastModified: 1_700_000_000_000,
        mimeType: 'audio/wav',
        durationSeconds: input.audioSeconds,
        hasVideo: false,
        extension: 'wav',
        trackIndex: null,
        audioTracks: [],
        fingerprint: input.fingerprint,
      },
      settings: {
        provider: 'cohere',
        chunkSeconds: 900,
        overlapSeconds: 8,
        audioProfile: 'mp3-48',
        language: 'ar',
        keepSourceCopy: true,
      },
      chunkCount: input.chunkCount,
      completedChunks: input.completedIndexes.length,
      failedChunks: 0,
      reviewChunks: 0,
      error: null,
      startedAt: now - 60_000,
      finishedAt: null,
    };

    const chunks = Array.from({ length: input.chunkCount }, (_, index) => {
      const completed = input.completedIndexes.includes(index);
      return {
        id: `${input.jobId}-${index}`,
        jobId: input.jobId,
        index,
        start: index,
        end: index + 1,
        duration: 1,
        status: completed ? 'completed' : 'pending',
        attempts: completed ? 1 : 0,
        provider: completed ? 'cohere' : null,
        model: completed ? 'e2e-seed-model' : null,
        text: completed ? (input.seededTexts[index] ?? null) : null,
        segments: null,
        error: null,
        unknownOutcome: false,
        lastAttemptKey: completed ? `att_e2e_seed_${index}` : null,
        updatedAt: now - 1_000,
      };
    });

    const sourceFile = {
      jobId: input.jobId,
      fingerprint: input.fingerprint,
      name: input.sourceName,
      size: input.audioBytes,
      lastModified: 1_700_000_000_000,
      type: 'audio/wav',
      blob: new Blob([audio], { type: 'audio/wav' }),
      savedAt: now - 60_000,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(['jobs', 'chunks', 'sourceFiles'], 'readwrite');
      tx.objectStore('jobs').put(job);
      for (const chunk of chunks) tx.objectStore('chunks').put(chunk);
      tx.objectStore('sourceFiles').put(sourceFile);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not seed IndexedDB'));
      tx.onabort = () => reject(tx.error ?? new Error('Seed transaction aborted'));
    });
    database.close();
  }, payload);
}

async function readStoredChunks(page: Page): Promise<StoredChunkRow[]> {
  return page.evaluate(async (jobId) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('arabic-lecture-transcriber', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB'));
    });
    try {
      const rows = await new Promise<StoredChunkRow[]>((resolve, reject) => {
        const tx = database.transaction('chunks', 'readonly');
        const index = tx.objectStore('chunks').index('jobId');
        const request = index.getAll(jobId) as IDBRequest<StoredChunkRow[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Could not read chunks'));
      });
      return rows
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((row) => ({
          index: row.index,
          status: row.status,
          text: row.text,
          attempts: row.attempts,
          provider: row.provider,
        }));
    } finally {
      database.close();
    }
  }, JOB_ID);
}

async function readStoredVerbatim(page: Page): Promise<string | null> {
  return page.evaluate(async (jobId) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('arabic-lecture-transcriber', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB'));
    });
    try {
      const record = await new Promise<{ verbatim?: string } | undefined>((resolve, reject) => {
        const tx = database.transaction('transcripts', 'readonly');
        const request = tx.objectStore('transcripts').get(jobId) as IDBRequest<
          { verbatim?: string } | undefined
        >;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Could not read the transcript'));
      });
      return record?.verbatim ?? null;
    } finally {
      database.close();
    }
  }, JOB_ID);
}

/** The chunks card table (the job page also renders a usage table). */
function chunkRows(page: Page) {
  return page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Chunks', exact: true }) })
    .locator('tbody tr');
}

test.describe('IndexedDB recovery', () => {
  test('reload restores completed chunks and does not retranscribe them', async ({ page }) => {
    const state = await installApiMocks(page);
    await signIn(page);
    await seedRecoveryJob(page, { jobStatus: 'paused', completedIndexes: [0, 1] });

    await page.goto(`/#/job/${JOB_ID}`);
    await page.reload();

    await expect(page.getByRole('heading', { name: SOURCE_NAME })).toBeVisible();
    await expect(page.getByText(/2 \/ 3 chunks completed/)).toBeVisible();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();

    const rows = chunkRows(page);
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(1).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(2).getByText('Pending', { exact: true })).toBeVisible();
    await expect(rows.nth(0)).toContainText(`${SEEDED_TEXTS[0]?.length ?? 0} chars`);
    await expect(rows.nth(1)).toContainText(`${SEEDED_TEXTS[1]?.length ?? 0} chars`);

    // A paused job must not restart on its own, and nothing stored is re-sent.
    await page.waitForTimeout(750);
    expect(state.transcribeCalls).toEqual([]);

    const stored = await readStoredChunks(page);
    expect(stored.map((chunk) => chunk.status)).toEqual(['completed', 'completed', 'pending']);
    expect(stored.map((chunk) => chunk.text)).toEqual([SEEDED_TEXTS[0], SEEDED_TEXTS[1], null]);
    expect(stored.map((chunk) => chunk.attempts)).toEqual([1, 1, 0]);
  });

  test('closing and reopening the app in a new tab restores the same chunks', async ({
    page,
    context,
  }) => {
    await installApiMocks(page);
    await signIn(page);
    await seedRecoveryJob(page, { jobStatus: 'paused', completedIndexes: [0, 1] });
    await page.close();

    // A new tab has no session (sessionStorage is per-tab) but shares IndexedDB.
    const reopened = await context.newPage();
    const reopenedState = await installApiMocks(reopened);
    await reopened.goto('/#/history');
    await reopened.locator('input[type="url"]').fill(WORKER_URL);
    await reopened.locator('input[type="password"]').fill('e2e-password');
    await reopened.getByRole('button', { name: 'Sign in' }).click();

    await expect(reopened.getByRole('heading', { name: 'Job history' })).toBeVisible();
    const jobRow = reopened.getByRole('row', { name: new RegExp(SOURCE_NAME.replace('.', '\\.')) });
    await expect(jobRow).toContainText('2/3');
    await expect(jobRow).toContainText('Paused');

    await jobRow.getByRole('button', { name: 'Open' }).click();
    await expect(reopened.getByRole('heading', { name: SOURCE_NAME })).toBeVisible();
    await expect(reopened.getByText(/2 \/ 3 chunks completed/)).toBeVisible();

    const rows = chunkRows(reopened);
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(1).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(2).getByText('Pending', { exact: true })).toBeVisible();

    await reopened.waitForTimeout(750);
    expect(reopenedState.transcribeCalls).toEqual([]);
  });

  test('resuming after reload sends only the pending chunk to the mocked provider', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const state = await installApiMocks(page);
    await signIn(page);
    await seedRecoveryJob(page, { jobStatus: 'processing', completedIndexes: [0, 1] });

    await page.goto(`/#/job/${JOB_ID}`);
    await page.reload();

    // The interrupted job auto-resumes, converts only the pending chunk with
    // local FFmpeg, and finishes with the stored chunks untouched.
    await expect(page.getByText(/3 \/ 3 chunks completed/)).toBeVisible({ timeout: 120_000 });

    const rows = chunkRows(page);
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(1).getByText('Completed', { exact: true })).toBeVisible();
    await expect(rows.nth(2).getByText('Completed', { exact: true })).toBeVisible();

    expect(state.transcribeCalls).toHaveLength(1);
    expect(state.transcribeCalls[0]).toMatchObject({
      provider: 'cohere',
      jobId: JOB_ID,
      chunkId: `${JOB_ID}-2`,
    });

    const stored = await readStoredChunks(page);
    expect(stored.map((chunk) => chunk.text)).toEqual([
      SEEDED_TEXTS[0],
      SEEDED_TEXTS[1],
      DEFAULT_MOCK_TRANSCRIBE_TEXT,
    ]);
    // Completed chunks keep their single original attempt.
    expect(stored.map((chunk) => chunk.attempts)).toEqual([1, 1, 1]);

    const verbatim = await readStoredVerbatim(page);
    expect(verbatim).toContain(SEEDED_TEXTS[0]);
    expect(verbatim).toContain(SEEDED_TEXTS[1]);
    expect(verbatim).toContain(DEFAULT_MOCK_TRANSCRIBE_TEXT);
  });
});

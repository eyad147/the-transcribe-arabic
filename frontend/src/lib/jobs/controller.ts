import {
  createOpaqueId,
  type AudioProfileId,
  type LanguageCode,
  type ProviderId,
} from '@alt/shared';
import type { ApiClient } from '../api/client';
import type { AppDatabase } from '../db/database';
import { ChunkExtractor, profileOrDefault } from '../audio/converter';
import type { FfmpegService, FfmpegState } from '../audio/ffmpeg';
import { fingerprintFile, probeMediaMetadata, validateSourceFile } from '../audio/metadata';
import { planChunks, type PlannedChunk } from '../audio/plan';
import { TranscriptionRunner, type TranscribeCaller } from './runner';
import type {
  AppSettings,
  AudioTrackInfo,
  ChunkRecord,
  JobSettings,
  TranscriptionJob,
} from './types';

export class MissingSourceError extends Error {
  constructor(
    message = 'The original recording is not available in this tab. Reselect the same file to continue.',
  ) {
    super(message);
    this.name = 'MissingSourceError';
  }
}

export class JobValidationError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = 'JobValidationError';
  }
}

export interface CreateJobResult {
  job: TranscriptionJob;
  plan: PlannedChunk[];
  /** False when keepSourceCopy was requested but IndexedDB could not store it. */
  sourceCopySaved: boolean;
}

function jobSettingsFrom(settings: AppSettings): JobSettings {
  return {
    provider: settings.provider,
    chunkSeconds: settings.chunkSeconds,
    overlapSeconds: settings.overlapSeconds,
    audioProfile: settings.audioProfile,
    language: settings.language,
    keepSourceCopy: settings.keepSourceCopy,
  };
}

export interface CreateJobOptions {
  /** Enumerates audio streams when `audioTracks` is not supplied. */
  ffmpeg?: FfmpegService;
  /** Audio-stream index for `-map 0:a:N`; required when several tracks exist. */
  trackIndex?: number | null;
  /** Result of a prior `probeAudioTracks` call, so the source is not probed twice. */
  audioTracks?: AudioTrackInfo[];
}

export interface TrackSelection {
  trackIndex: number | null;
  audioTracks: AudioTrackInfo[];
}

/**
 * Validates the chosen audio stream. Multiple tracks must be resolved by the
 * user (or the caller) rather than silently falling back to the first stream.
 */
export function resolveTrackSelection(input: {
  trackIndex?: number | null;
  audioTracks?: AudioTrackInfo[];
}): TrackSelection {
  const audioTracks = input.audioTracks ?? [];
  const trackIndex = input.trackIndex ?? null;

  if (trackIndex !== null) {
    if (!Number.isInteger(trackIndex) || trackIndex < 0) {
      throw new JobValidationError('The selected audio track is not valid.');
    }
    if (audioTracks.length > 0 && !audioTracks.some((track) => track.audioIndex === trackIndex)) {
      throw new JobValidationError('The selected audio track is not present in this recording.');
    }
  }

  if (trackIndex === null && audioTracks.length > 1) {
    throw new JobValidationError(
      'This recording has more than one audio track. Choose which track contains the lecture.',
    );
  }

  return { trackIndex, audioTracks };
}

export async function resolveCreateJobTracks(
  file: File,
  options: CreateJobOptions,
): Promise<TrackSelection> {
  const trackIndex = options.trackIndex ?? null;
  // Caller supplied probe results (e.g. the UI already detected tracks): trust
  // them and do not probe twice. An explicit empty array means "no tracks".
  if (options.audioTracks !== undefined) {
    return resolveTrackSelection({ trackIndex, audioTracks: options.audioTracks });
  }
  if (options.ffmpeg) {
    let probedTracks: AudioTrackInfo[] | null = null;
    try {
      const probed = await probeAudioTracks(options.ffmpeg, file);
      probedTracks = probed.tracks;
    } catch {
      // Stream enumeration is best-effort here; conversion reports real errors.
      probedTracks = null;
    }
    if (probedTracks !== null) {
      // Never swallow track-selection errors: a multi-track file without an
      // explicit trackIndex must not silently fall back to the first track.
      return resolveTrackSelection({ trackIndex, audioTracks: probedTracks });
    }
  }
  return resolveTrackSelection({ trackIndex });
}

/** Probes duration, validates limits, and creates the local job record. */
export async function createJob(
  db: AppDatabase,
  file: File,
  settings: AppSettings,
  options: CreateJobOptions = {},
): Promise<CreateJobResult> {
  const validation = validateSourceFile(file);
  if (validation.errors.length > 0) {
    throw new JobValidationError(
      validation.errors[0] ?? 'This file cannot be used.',
      validation.errors,
    );
  }

  const metadata = await probeMediaMetadata(file);
  const selection = await resolveCreateJobTracks(file, options);
  const plan = planChunks({
    durationSeconds: metadata.durationSeconds,
    chunkSeconds: settings.chunkSeconds,
    overlapSeconds: settings.overlapSeconds,
  });
  const fingerprint = await fingerprintFile(file);
  const now = Date.now();
  const extension = file.name.includes('.')
    ? (file.name.split('.').pop()?.toLowerCase() ?? '')
    : '';

  const job: TranscriptionJob = {
    id: createOpaqueId('job'),
    createdAt: now,
    updatedAt: now,
    status: 'queued',
    source: {
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      mimeType: file.type || 'application/octet-stream',
      durationSeconds: metadata.durationSeconds,
      hasVideo: metadata.hasVideo,
      extension,
      trackIndex: selection.trackIndex,
      audioTracks: selection.audioTracks,
      fingerprint,
    },
    settings: jobSettingsFrom(settings),
    chunkCount: plan.length,
    completedChunks: 0,
    failedChunks: 0,
    reviewChunks: 0,
    error: null,
    startedAt: null,
    finishedAt: null,
  };

  const chunks: ChunkRecord[] = plan.map((planned) => ({
    id: `${job.id}-${planned.index}`,
    jobId: job.id,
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
  }));

  await db.putJob(job);
  await db.putChunks(chunks);

  if (settings.keepSourceCopy) {
    try {
      await db.putSourceFile({
        jobId: job.id,
        fingerprint,
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        type: file.type || 'application/octet-stream',
        blob: file,
        savedAt: now,
      });
    } catch {
      // The copy is a convenience for recovery; transcription can still run
      // from the selected File in this session. Reported to the caller so the
      // UI can warn that a reload will require reselecting the file.
      return { job, plan, sourceCopySaved: false };
    }
  }

  return { job, plan, sourceCopySaved: settings.keepSourceCopy };
}

export interface ProbeTracksResult {
  tracks: AudioTrackInfo[];
  durationSeconds: number | null;
}

/**
 * Enumerates audio streams with FFmpeg. Only called for containers that may
 * carry several tracks (video files), because it copies the source into
 * FFmpeg's virtual filesystem.
 */
export async function probeAudioTracks(
  ffmpeg: FfmpegService,
  file: File,
  onState?: (state: FfmpegState, message?: string) => void,
): Promise<ProbeTracksResult> {
  const extractor = new ChunkExtractor(ffmpeg, file, [], {
    profile: profileOrDefault('mp3-48'),
    trackIndex: null,
  });
  try {
    await ffmpeg.load(onState);
    const tracks = await extractor.open();
    return { tracks, durationSeconds: null };
  } finally {
    await extractor.close();
  }
}

export interface StartJobOptions {
  db: AppDatabase;
  client: Pick<ApiClient, 'transcribe'>;
  ffmpeg: FfmpegService;
  jobId: string;
  /** A freshly selected File (or a stored copy). Verified against the fingerprint. */
  file?: File | null;
  onUpdate?: (job: TranscriptionJob, chunks: ChunkRecord[]) => void;
  onProgress?: (progress: {
    chunkIndex: number;
    ratio: number | null;
    overallRatio: number;
  }) => void;
  onFfmpegState?: (state: FfmpegState, message?: string) => void;
  onRunner?: (runner: TranscriptionRunner) => void;
}

export interface RunningJob {
  runner: TranscriptionRunner;
  job: TranscriptionJob;
  done: Promise<{ job: TranscriptionJob; chunks: ChunkRecord[] }>;
}

async function resolveSource(
  db: AppDatabase,
  job: TranscriptionJob,
  file?: File | null,
): Promise<File> {
  if (file) {
    const fingerprint = await fingerprintFile(file);
    if (fingerprint !== job.source.fingerprint) {
      throw new JobValidationError(
        'The selected file is not the recording this job was created from.',
        ['File name, size, and contents must match the original recording.'],
      );
    }
    return file;
  }
  const stored = await db.getSourceFile(job.id);
  if (stored && stored.fingerprint === job.source.fingerprint) {
    return new File([stored.blob], stored.name, {
      type: stored.type,
      lastModified: stored.lastModified,
    });
  }
  throw new MissingSourceError();
}

function planFromChunks(chunks: ChunkRecord[]): PlannedChunk[] {
  return chunks.map((chunk) => ({
    index: chunk.index,
    start: chunk.start,
    end: chunk.end,
    duration: chunk.duration,
  }));
}

/** Starts or resumes the sequential runner for a persisted job. */
export async function startJob(options: StartJobOptions): Promise<RunningJob> {
  const { db, client, ffmpeg, jobId, onUpdate, onProgress, onFfmpegState, onRunner } = options;
  const job = await db.getJob(jobId);
  if (!job) throw new JobValidationError('This job no longer exists.');

  const source = await resolveSource(db, job, options.file ?? null);
  const chunks = await db.listChunks(jobId);
  if (chunks.length === 0) throw new JobValidationError('This job has no chunk plan.');

  const profile = profileOrDefault(job.settings.audioProfile);
  const extractor = new ChunkExtractor(ffmpeg, source, planFromChunks(chunks), {
    profile,
    trackIndex: job.source.trackIndex,
    ...(onProgress ? { onProgress } : {}),
  });

  const caller: TranscribeCaller = {
    transcribe: async (input) => {
      const response = await client.transcribe({
        provider: input.provider,
        blob: input.blob,
        filename: input.filename,
        jobId: input.jobId,
        chunkId: input.chunkId,
        idempotencyKey: input.idempotencyKey,
        language: input.language,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      return {
        model: response.model,
        text: response.text,
        ...(response.segments ? { segments: response.segments } : {}),
        meta: response.meta,
      };
    },
  };

  const runner = new TranscriptionRunner({
    job,
    plan: planFromChunks(chunks),
    client: caller,
    store: db,
    extractChunk: (chunk, signal) => extractor.extract(chunk, signal),
    ...(onUpdate ? { onUpdate } : {}),
  });
  onRunner?.(runner);

  const done = runner.start().finally(async () => {
    try {
      await extractor.close();
    } catch {
      // The virtual FS may already be gone after a forced terminate.
    }
    if (onFfmpegState && ffmpeg.getState() === 'ready') onFfmpegState('ready');
  });

  return { runner, job, done };
}

/** Removes a job, its chunks, transcript, usage rows, and stored copy. */
export async function deleteJob(db: AppDatabase, jobId: string): Promise<void> {
  await db.deleteJob(jobId);
}

export interface NewJobDefaults {
  provider: ProviderId;
  chunkSeconds: number;
  overlapSeconds: number;
  audioProfile: AudioProfileId;
  language: LanguageCode;
}

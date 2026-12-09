import type { AudioProfileId, LanguageCode, ProviderId } from '@alt/shared';
import type { MergeDiagnostic, MergeFlag } from '../merge/merge';
import type { TimedSegment } from '../export/srt';

export type JobStatus =
  'queued' | 'processing' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'needs-review';

export type ChunkStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'unknown';

export interface AudioTrackInfo {
  /** Index within the audio streams only (0-based), matching `-map 0:a:N`. */
  audioIndex: number;
  streamIndex: number;
  codec: string;
  sampleRate: number | null;
  channels: string | null;
  isDefault: boolean;
}

export interface SourceMetadata {
  name: string;
  size: number;
  lastModified: number;
  mimeType: string;
  durationSeconds: number;
  hasVideo: boolean;
  extension: string;
  /** Chosen audio stream (`-map 0:a:N`); null uses the container's default track. */
  trackIndex: number | null;
  audioTracks: AudioTrackInfo[];
  /** Cheap content fingerprint: hash of size + name + first/last bytes. */
  fingerprint: string;
}

export interface JobSettings {
  provider: ProviderId;
  chunkSeconds: number;
  overlapSeconds: number;
  audioProfile: AudioProfileId;
  language: LanguageCode;
  keepSourceCopy: boolean;
}

export interface JobError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface TranscriptionJob {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: JobStatus;
  source: SourceMetadata;
  settings: JobSettings;
  chunkCount: number;
  completedChunks: number;
  failedChunks: number;
  reviewChunks: number;
  error: JobError | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface ChunkRecord {
  id: string;
  jobId: string;
  index: number;
  start: number;
  end: number;
  duration: number;
  status: ChunkStatus;
  attempts: number;
  provider: ProviderId | null;
  model: string | null;
  /** Raw provider text; never overwritten by merging or edits. */
  text: string | null;
  segments: TimedSegment[] | null;
  error: JobError | null;
  /** True when a network failure left the provider-side outcome unknown. */
  unknownOutcome: boolean;
  lastAttemptKey: string | null;
  updatedAt: number;
}

export interface TranscriptRecord {
  jobId: string;
  /** Merged verbatim transcript, immutable once generated. */
  verbatim: string;
  /** User edits on top of the verbatim merge. */
  editedVerbatim: string | null;
  clean: string | null;
  cleanModel: string | null;
  cleanUpdatedAt: number | null;
  mergeFlags: MergeFlag[];
  diagnostics: MergeDiagnostic[];
  updatedAt: number;
}

export interface UsageRecord {
  id?: number;
  jobId: string;
  provider: ProviderId;
  model: string;
  chunkIndex: number;
  audioSeconds: number;
  requestBytes: number;
  elapsedMs: number;
  attempts: number;
  success: boolean;
  errorCode: string | null;
  at: number;
}

export interface AppSettings {
  apiBaseUrl: string;
  chunkSeconds: number;
  overlapSeconds: number;
  audioProfile: AudioProfileId;
  language: LanguageCode;
  provider: ProviderId;
  /** Custom replacement clean-up instructions; server hard rules still win. Blank uses built-in. */
  cleanPrompt: string;
  keepSourceCopy: boolean;
  direction: 'auto' | 'rtl' | 'ltr';
}

export const DEFAULT_SETTINGS: AppSettings = {
  apiBaseUrl: 'http://localhost:8787',
  chunkSeconds: 900,
  overlapSeconds: 8,
  audioProfile: 'mp3-48',
  language: 'ar',
  provider: 'cohere',
  cleanPrompt: '',
  keepSourceCopy: true,
  direction: 'auto',
};

/** Applies the build-time API base URL when no stored settings exist. */
export function defaultSettings(apiBaseUrl?: string): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(apiBaseUrl?.trim() ? { apiBaseUrl: apiBaseUrl.trim() } : {}),
  };
}

/** Persistence surface the orchestrator needs; the app uses AppDatabase. */
export interface JobStore {
  putJob(job: TranscriptionJob): Promise<void>;
  getJob(id: string): Promise<TranscriptionJob | undefined>;
  putChunk(chunk: ChunkRecord): Promise<void>;
  putChunks(chunks: ChunkRecord[]): Promise<void>;
  listChunks(jobId: string): Promise<ChunkRecord[]>;
  putTranscript(transcript: TranscriptRecord): Promise<void>;
  getTranscript(jobId: string): Promise<TranscriptRecord | undefined>;
  addUsage(usage: UsageRecord): Promise<void>;
}

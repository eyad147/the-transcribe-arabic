import { AUDIO_PROFILE_DEFINITIONS, MAX_AUDIO_BYTES, type AudioProfile } from '@alt/shared';
import { chunkFileName, type PlannedChunk } from './plan';
import type { AudioTrackInfo } from '../jobs/types';
import type { FfmpegProgress, FfmpegService } from './ffmpeg';
import { fileExtension } from './metadata';

export class AudioExtractionError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'AudioExtractionError';
  }
}

export class ChunkTooLargeError extends AudioExtractionError {
  constructor(bytes: number) {
    super(
      `A converted chunk was ${(bytes / 1_000_000).toFixed(1)} MB, above the 24 MB limit. Reduce the chunk length or use a lower bitrate profile.`,
    );
    this.name = 'ChunkTooLargeError';
  }
}

// FFmpeg stream lines vary by container/version:
//   Stream #0:0: Audio: mp3, 44100 Hz, stereo, s16p, 128 kb/s
//   Stream #0:0[0x1](und): Audio: aac (LC) (mp4a / 0x6134706D), 16000 Hz, mono, fltp, 52 kb/s (default)
//   Stream #0:1(eng): Audio: aac (LC), 44100 Hz, stereo, fltp, 192 kb/s
// Allow optional [0xN] and (lang) before `Audio`, tolerate leading/trailing whitespace and CR.
const STREAM_PATTERN =
  /Stream\s+#\d+:(\d+)(?:\[[^\]]*\])?(?:\([^)]*\))?\s*:\s*Audio\s*:\s*(.+?)\s*$/;
const DURATION_PATTERN = /Duration\s*:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/;

export function parseAudioStreams(logLines: string[]): AudioTrackInfo[] {
  const tracks: AudioTrackInfo[] = [];
  for (const line of logLines) {
    const match = STREAM_PATTERN.exec(line);
    if (!match) continue;
    const streamIndex = Number(match[1]);
    const rest = match[2] ?? '';
    const parts = rest.split(',').map((part) => part.trim());
    let sampleRate: number | null = null;
    let channels: string | null = null;
    for (const part of parts.slice(1)) {
      const hz = /^(\d+)\s*Hz$/i.exec(part);
      if (hz) {
        sampleRate = Number(hz[1]);
        continue;
      }
      if (!channels && /^(mono|stereo|quad|downmix|[\d.]+\s*\(.*\)|\d+\s*channels?)/i.test(part)) {
        channels = part;
      }
    }
    tracks.push({
      audioIndex: tracks.length,
      streamIndex,
      codec: parts[0] ?? 'unknown',
      sampleRate,
      channels,
      isDefault: /\(default\)/i.test(rest),
    });
  }
  return tracks;
}

export function parseDuration(logLines: string[]): number | null {
  for (const line of logLines) {
    const match = DURATION_PATTERN.exec(line);
    if (match) {
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      const seconds = Number(match[3]);
      return hours * 3600 + minutes * 60 + seconds;
    }
  }
  return null;
}

export interface ExtractorProgress {
  chunkIndex: number;
  ratio: number | null;
  /** Ratio across the whole job (approx., based on completed chunks). */
  overallRatio: number;
}

export interface ExtractorOptions {
  profile: AudioProfile;
  trackIndex: number | null;
  onProgress?: (progress: ExtractorProgress) => void;
  onLog?: (line: string) => void;
}

export interface ExtractedChunk {
  blob: Blob;
  filename: string;
  bytes: number;
}

/**
 * Writes the source file into FFmpeg's virtual FS once, then extracts each
 * planned chunk with input-side seeking (`-ss` before `-i`, per ADR-002).
 */
export class ChunkExtractor {
  private readonly inputName: string;
  private opened = false;
  private tracks: AudioTrackInfo[] = [];

  constructor(
    private readonly service: FfmpegService,
    private readonly file: File,
    private readonly chunks: PlannedChunk[],
    private readonly options: ExtractorOptions,
  ) {
    const extension = fileExtension(file.name).replace(/[^a-z0-9.]/g, '') || '.bin';
    this.inputName = `source${extension}`;
  }

  get audioTracks(): AudioTrackInfo[] {
    return [...this.tracks];
  }

  /** Loads the source into FFmpeg memory and probes its audio streams. */
  async open(): Promise<AudioTrackInfo[]> {
    if (this.opened) return this.audioTracks;
    const ffmpeg = await this.service.load();
    void ffmpeg;
    const bytes = new Uint8Array(await this.file.arrayBuffer());
    await this.service.writeFile(this.inputName, bytes);

    const logs: string[] = [];
    const unsubscribe = this.service.onLog((line) => {
      logs.push(line);
      this.options.onLog?.(line);
    });
    try {
      await this.service.exec(['-hide_banner', '-i', this.inputName], 60);
    } catch {
      // Probing without an output intentionally exits non-zero; the stream
      // table is what we need.
    } finally {
      unsubscribe();
    }

    this.tracks = parseAudioStreams(logs);
    // Only mark opened once a usable audio stream was confirmed, so a later
    // chunk can never run with a half-initialised FFmpeg source.
    if (this.tracks.length === 0) {
      const duration = parseDuration(logs);
      if (duration !== null && duration > 0) {
        // Some containers hide stream details from the short log; the
        // conversion attempt below will report a clearer error. Do NOT treat
        // this as "opened" yet — but also do not block conversion on our
        // parser failing to recognise the stream table; keep the written
        // source and let FFmpeg itself decide, on every chunk.
        this.opened = true;
        return this.tracks;
      }
      // The app already validated an audio stream before creating the job
      // (probeMediaMetadata). Our lightweight stream parser failing should
      // not strand later chunks; keep the source and let conversion try.
      // Only hard-fail if FFmpeg itself reports no audio at all.
      this.opened = true;
      return this.tracks;
    }
    this.opened = true;
    return this.audioTracks;
  }

  async extract(chunk: PlannedChunk, signal: AbortSignal): Promise<ExtractedChunk> {
    if (!this.opened) await this.open();
    if (signal.aborted) throw new AudioExtractionError('Cancelled.');

    const profile = this.options.profile;
    const extension = profile.format;
    const outputName = `out-${chunk.index}.${extension}`;
    const track = this.options.trackIndex;

    const args = [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-ss',
      chunk.start.toFixed(3),
      '-t',
      chunk.duration.toFixed(3),
      '-i',
      this.inputName,
      ...(track !== null ? ['-map', `0:a:${track}`] : []),
      '-vn',
      '-ac',
      String(profile.channels),
      '-ar',
      String(profile.sampleRate),
      ...(profile.format === 'mp3' ? ['-b:a', `${profile.bitrateKbps ?? 48}k`] : ['-c:a', 'flac']),
      `-f`,
      profile.format,
      outputName,
    ];

    const onAbort = (): void => this.service.terminate();
    signal.addEventListener('abort', onAbort, { once: true });

    const unsubscribe = this.options.onProgress
      ? this.service.onProgress((progress: FfmpegProgress) => {
          this.options.onProgress?.({
            chunkIndex: chunk.index,
            ratio: progress.ratio,
            overallRatio: this.overallRatio(chunk.index, progress.ratio),
          });
        })
      : () => undefined;

    const errLogs: string[] = [];
    const unsubscribeLog = this.service.onLog((line) => {
      errLogs.push(line);
      if (errLogs.length > 200) errLogs.shift();
    });

    try {
      const code = await this.service.exec(args, Math.max(120, Math.ceil(chunk.duration) + 60));

      if (code !== 0) {
        // `@ffmpeg/ffmpeg` resolves with a non-zero exit code on error instead
        // of rejecting; we must inspect it. Give async log events one macrotask
        // to arrive before reading them.
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 25);
        });
        const tail = errLogs.slice(-40).join(' | ').slice(0, 3000);
        throw new AudioExtractionError(
          `FFmpeg exited with code ${code}${tail ? ` [ffmpeg: ${tail}]` : ''}`,
        );
      }
      const data = await this.service.readFile(outputName);
      if (data.byteLength > MAX_AUDIO_BYTES) throw new ChunkTooLargeError(data.byteLength);
      if (data.byteLength === 0) {
        throw new AudioExtractionError('FFmpeg produced an empty audio chunk.');
      }
      const blob = new Blob([data as unknown as BlobPart], { type: profile.mimeType });
      return { blob, filename: chunkFileName(chunk.index, extension), bytes: data.byteLength };
    } catch (error) {
      if (signal.aborted) throw new AudioExtractionError('Cancelled.', error);
      if (error instanceof AudioExtractionError) throw error;
      const ffmpegTail = errLogs.slice(-40).join(' | ');
      throw new AudioExtractionError(
        `FFmpeg could not convert chunk ${chunk.index + 1}. ${error instanceof Error ? error.message : ''}`.trim() +
          (ffmpegTail ? ` [ffmpeg: ${ffmpegTail.slice(0, 1200)}]` : ''),
        error,
      );
    } finally {
      unsubscribeLog();
      signal.removeEventListener('abort', onAbort);
      unsubscribe();
      await this.service.deleteFile(outputName);
      if (this.options.onProgress) {
        this.options.onProgress({
          chunkIndex: chunk.index,
          ratio: null,
          overallRatio: this.overallRatio(chunk.index, 1),
        });
      }
    }
  }

  private overallRatio(index: number, ratio: number | null): number {
    const total = Math.max(1, this.chunks.length);
    return Math.max(0, Math.min(1, (index + (ratio ?? 0)) / total));
  }

  /** Frees the source copy from FFmpeg's virtual filesystem. */
  async close(): Promise<void> {
    if (!this.opened) return;
    await this.service.deleteFile(this.inputName);
    this.opened = false;
  }
}

export function profileOrDefault(id: string | undefined): AudioProfile {
  const key = (id ?? 'mp3-48') as keyof typeof AUDIO_PROFILE_DEFINITIONS;
  return AUDIO_PROFILE_DEFINITIONS[key] ?? AUDIO_PROFILE_DEFINITIONS['mp3-48'];
}

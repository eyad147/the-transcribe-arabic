import { describe, expect, it } from 'vitest';
import {
  JobValidationError,
  probeAudioTracks,
  resolveCreateJobTracks,
  resolveTrackSelection,
} from './controller';
import type { FfmpegService } from '../audio/ffmpeg';
import type { AudioTrackInfo } from './types';

function track(audioIndex: number, isDefault = false): AudioTrackInfo {
  return {
    audioIndex,
    streamIndex: audioIndex + 1,
    codec: 'aac',
    sampleRate: 48_000,
    channels: 'stereo',
    isDefault,
  };
}

describe('resolveTrackSelection', () => {
  it('keeps null when no tracks have been probed', () => {
    expect(resolveTrackSelection({})).toEqual({ trackIndex: null, audioTracks: [] });
  });

  it('accepts the only audio track without forcing an explicit choice', () => {
    const only = track(0, true);
    expect(resolveTrackSelection({ audioTracks: [only] })).toEqual({
      trackIndex: null,
      audioTracks: [only],
    });
    expect(resolveTrackSelection({ trackIndex: 0, audioTracks: [only] }).trackIndex).toBe(0);
  });

  it('refuses to silently pick the first of several tracks', () => {
    const tracks = [track(0, true), track(1)];
    expect(() => resolveTrackSelection({ audioTracks: tracks })).toThrow(JobValidationError);
    expect(() => resolveTrackSelection({ audioTracks: tracks })).toThrow(
      /more than one audio track/i,
    );
  });

  it('accepts an explicit track from a multi-track file', () => {
    const tracks = [track(0, true), track(1)];
    expect(resolveTrackSelection({ trackIndex: 1, audioTracks: tracks }).trackIndex).toBe(1);
  });

  it('rejects an unknown or invalid track index', () => {
    const tracks = [track(0), track(1)];
    expect(() => resolveTrackSelection({ trackIndex: 4, audioTracks: tracks })).toThrow(
      /not present/i,
    );
    expect(() => resolveTrackSelection({ trackIndex: -1 })).toThrow(/not valid/i);
    expect(() => resolveTrackSelection({ trackIndex: 0.5 })).toThrow(/not valid/i);
  });
});

/** Minimal FfmpegService stub that replays canned stream-table log lines. */
function makeFfmpegStub(streamLines: string[]): FfmpegService {
  const listeners = new Set<(line: string) => void>();
  const stub = {
    load: async () => ({}),
    writeFile: async () => undefined,
    deleteFile: async () => undefined,
    readFile: async () => new Uint8Array([1, 2, 3]),
    exec: async () => {
      for (const line of streamLines) {
        for (const listener of listeners) listener(line);
      }
      // FFmpeg exits non-zero for `-i` with no output; that is expected.
      return 1;
    },
    onLog: (listener: (line: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onProgress: () => () => undefined,
    terminate: () => undefined,
    getState: () => 'ready',
    isReady: () => true,
  };
  return stub as unknown as FfmpegService;
}

function sourceFile(): File {
  return new File([new Uint8Array([1, 2, 3, 4])], 'lecture.mp4', { type: 'video/mp4' });
}

const MULTI_TRACK_LINES = [
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'lecture.mp4':",
  '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1280x720, 25 fps',
  '  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 192 kb/s (default)',
  '  Stream #0:2[0x3](und): Audio: aac (LC), 48000 Hz, mono, fltp, 96 kb/s',
];

describe('probeAudioTracks', () => {
  it('enumerates every audio stream with 0-based audioIndex for -map 0:a:N', async () => {
    const result = await probeAudioTracks(makeFfmpegStub(MULTI_TRACK_LINES), sourceFile());
    expect(result.tracks).toHaveLength(2);
    expect(result.tracks.map((t) => t.audioIndex)).toEqual([0, 1]);
    expect(result.tracks.map((t) => t.streamIndex)).toEqual([1, 2]);
    expect(result.tracks[0]?.isDefault).toBe(true);
    expect(result.tracks[1]?.channels).toBe('mono');
  });

  it('returns an empty list when no audio stream is present', async () => {
    const result = await probeAudioTracks(
      makeFfmpegStub(['  Stream #0:0: Video: h264, yuv420p, 1280x720, 25 fps']),
      sourceFile(),
    );
    expect(result.tracks).toEqual([]);
  });
});

describe('resolveCreateJobTracks', () => {
  it('trusts caller-supplied audioTracks without probing again', async () => {
    const tracks = [track(0, true), track(1)];
    await expect(
      resolveCreateJobTracks(sourceFile(), { trackIndex: 1, audioTracks: tracks }),
    ).resolves.toEqual({ trackIndex: 1, audioTracks: tracks });
  });

  it('honours an explicit empty audioTracks list', async () => {
    await expect(resolveCreateJobTracks(sourceFile(), { audioTracks: [] })).resolves.toEqual({
      trackIndex: null,
      audioTracks: [],
    });
  });

  it('probes with ffmpeg when audioTracks is not supplied', async () => {
    const selection = await resolveCreateJobTracks(sourceFile(), {
      ffmpeg: makeFfmpegStub(MULTI_TRACK_LINES),
      trackIndex: 1,
    });
    expect(selection.trackIndex).toBe(1);
    expect(selection.audioTracks).toHaveLength(2);
  });

  it('does NOT silently assume the first track of a multi-track source', async () => {
    // Regression: a multi-track probe must propagate JobValidationError, not be
    // swallowed by the best-effort enumeration catch.
    await expect(
      resolveCreateJobTracks(sourceFile(), { ffmpeg: makeFfmpegStub(MULTI_TRACK_LINES) }),
    ).rejects.toThrow(JobValidationError);
    await expect(
      resolveCreateJobTracks(sourceFile(), { ffmpeg: makeFfmpegStub(MULTI_TRACK_LINES) }),
    ).rejects.toThrow(/more than one audio track/i);
  });

  it('falls back to conversion when stream enumeration itself fails', async () => {
    const broken = {
      load: async () => {
        throw new Error('ffmpeg could not load');
      },
    } as unknown as FfmpegService;
    await expect(resolveCreateJobTracks(sourceFile(), { ffmpeg: broken })).resolves.toEqual({
      trackIndex: null,
      audioTracks: [],
    });
  });
});

import { describe, expect, it } from 'vitest';
import {
  ChunkExtractor,
  ChunkTooLargeError,
  parseAudioStreams,
  parseDuration,
  profileOrDefault,
} from './converter';
import type { FfmpegService } from './ffmpeg';

describe('parseAudioStreams', () => {
  it('parses a plain mp3 audio stream', () => {
    const tracks = parseAudioStreams([
      '  Stream #0:0: Audio: mp3, 44100 Hz, stereo, s16p, 128 kb/s',
    ]);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      audioIndex: 0,
      streamIndex: 0,
      codec: 'mp3',
      sampleRate: 44100,
      channels: 'stereo',
      isDefault: false,
    });
  });

  it('parses M4A/AAC with [0xN], (lang) and (default)', () => {
    const tracks = parseAudioStreams([
      '  Stream #0:0[0x1](und): Audio: aac (LC) (mp4a / 0x6134706D), 16000 Hz, mono, fltp, 52 kb/s (default)',
    ]);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      streamIndex: 0,
      codec: 'aac (LC) (mp4a / 0x6134706D)',
      sampleRate: 16000,
      channels: 'mono',
      isDefault: true,
    });
  });

  it('parses language-tagged non-default audio stream', () => {
    const tracks = parseAudioStreams([
      '  Stream #0:1(eng): Audio: aac (LC), 44100 Hz, stereo, fltp, 192 kb/s',
    ]);
    expect(tracks[0]).toMatchObject({ streamIndex: 1, audioIndex: 0, isDefault: false });
  });

  it('returns every audio stream for multi-track input and ignores non-audio lines', () => {
    const tracks = parseAudioStreams([
      "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'lecture.mp4':",
      '  Duration: 00:01:00.00, start: 0.000000, bitrate: 128 kb/s',
      '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1280x720, 25 fps',
      '  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 192 kb/s (default)',
      '  Stream #0:2[0x3](und): Audio: aac (LC), 48000 Hz, mono, fltp, 96 kb/s',
    ]);
    expect(tracks).toHaveLength(2);
    expect(tracks.map((t) => t.streamIndex)).toEqual([1, 2]);
    expect(tracks.map((t) => t.audioIndex)).toEqual([0, 1]);
  });

  it('returns empty array when no audio stream is present', () => {
    expect(parseAudioStreams(['Stream #0:0: Video: h264, yuv420p', 'garbage', ''])).toEqual([]);
  });
});

describe('parseDuration', () => {
  it('parses HH:MM:SS.ss', () => {
    expect(parseDuration(['Duration: 00:10:00.00, start: 0.000000, bitrate: 48 kb/s'])).toBe(600);
    expect(parseDuration(['Duration: 01:30:00.50, start: 0.000000'])).toBe(5400.5);
  });

  it('returns null when no duration is present', () => {
    expect(parseDuration(['Stream #0:0: Audio: mp3, 44100 Hz'])).toBeNull();
  });
});

describe('ChunkTooLargeError', () => {
  it('has a clear name and reduce-chunk message', () => {
    const err = new ChunkTooLargeError(25_000_000);
    expect(err.name).toBe('ChunkTooLargeError');
    expect(err).toBeInstanceOf(ChunkTooLargeError);
    expect(err.message).toContain('24 MB');
    expect(err.message).toContain('Reduce the chunk length or use a lower bitrate profile.');
  });
});

describe('profileOrDefault', () => {
  it('falls back to the default profile for unknown ids', () => {
    expect(profileOrDefault(undefined).id).toBe('mp3-48');
    expect(profileOrDefault('nope').id).toBe('mp3-48');
    expect(profileOrDefault('flac-16k').id).toBe('flac-16k');
  });
});

describe('ChunkExtractor track selection', () => {
  function mockService(captured: string[][]): FfmpegService {
    const stub = {
      load: async () => ({}),
      writeFile: async () => undefined,
      deleteFile: async () => undefined,
      readFile: async () => new Uint8Array([1, 2, 3, 4]),
      exec: async (args: string[]) => {
        captured.push(args);
        return 0;
      },
      onLog: () => () => undefined,
      onProgress: () => () => undefined,
      terminate: () => undefined,
      getState: () => 'ready',
      isReady: () => true,
    };
    return stub as unknown as FfmpegService;
  }

  const chunk = { index: 0, start: 0, end: 1, duration: 1 };

  async function runExtract(trackIndex: number | null, captured: string[][]): Promise<void> {
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'lecture.mp4', { type: 'video/mp4' });
    const extractor = new ChunkExtractor(mockService(captured), file, [chunk], {
      profile: profileOrDefault('mp3-48'),
      trackIndex,
    });
    await extractor.extract(chunk, new AbortController().signal);
    await extractor.close();
  }

  it('maps the chosen audio stream with -map 0:a:N', async () => {
    const captured: string[][] = [];
    await runExtract(1, captured);
    const extraction = captured.find((args) => args.includes('-ar')) ?? [];
    const mapAt = extraction.indexOf('-map');
    expect(mapAt).toBeGreaterThanOrEqual(0);
    expect(extraction[mapAt + 1]).toBe('0:a:1');
  });

  it('maps the first audio stream explicitly when track 0 is chosen', async () => {
    const captured: string[][] = [];
    await runExtract(0, captured);
    const extraction = captured.find((args) => args.includes('-ar')) ?? [];
    const mapAt = extraction.indexOf('-map');
    expect(mapAt).toBeGreaterThanOrEqual(0);
    expect(extraction[mapAt + 1]).toBe('0:a:0');
  });

  it('omits -map only when no explicit track is selected', async () => {
    const captured: string[][] = [];
    await runExtract(null, captured);
    const extraction = captured.find((args) => args.includes('-ar')) ?? [];
    expect(extraction).not.toContain('-map');
  });
});

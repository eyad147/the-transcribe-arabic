import { FFmpeg } from '@ffmpeg/ffmpeg';

export interface ExecProgress {
  ratio: number;
  timeUs: number;
}

/**
 * Thin wrapper around @ffmpeg/ffmpeg that makes asset loading, execution and
 * cleanup explicit. Single-thread core only: no SharedArrayBuffer, no COOP/COEP.
 */
export class FfmpegRunner {
  private readonly ffmpeg = new FFmpeg();
  private logSink: (line: string) => void = () => {};

  constructor() {
    this.ffmpeg.on('log', ({ message }) => this.logSink(message));
  }

  setLogSink(sink: (line: string) => void): void {
    this.logSink = sink;
  }

  async load(): Promise<void> {
    // BASE_URL always ends with "/" in Vite.
    const base = import.meta.env.BASE_URL;
    await this.ffmpeg.load({
      coreURL: `${base}ffmpeg-core/ffmpeg-core.js`,
      wasmURL: `${base}ffmpeg-core/ffmpeg-core.wasm`,
    });
  }

  get loaded(): boolean {
    return this.ffmpeg.loaded;
  }

  async exec(args: string[], onProgress?: (p: ExecProgress) => void): Promise<number> {
    const handler = onProgress
      ? ({ progress, time }: { progress: number; time: number }) => onProgress({ ratio: progress, timeUs: time })
      : null;
    if (handler) this.ffmpeg.on('progress', handler);
    try {
      // 30 minutes of wall time per command; far above the expected time for a
      // 2-hour lecture on a slow laptop.
      return await this.ffmpeg.exec(args, 30 * 60 * 1000);
    } finally {
      if (handler) this.ffmpeg.off('progress', handler);
    }
  }

  async write(name: string, data: Uint8Array): Promise<void> {
    await this.ffmpeg.writeFile(name, data);
  }

  async read(name: string): Promise<Uint8Array> {
    const data = await this.ffmpeg.readFile(name);
    if (typeof data === 'string') throw new Error(`expected binary data from ${name}`);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }

  async remove(name: string): Promise<void> {
    try {
      await this.ffmpeg.deleteFile(name);
    } catch {
      // Deleting a file that was never written is not a failure for cleanup.
    }
  }

  terminate(): void {
    this.ffmpeg.terminate();
  }
}

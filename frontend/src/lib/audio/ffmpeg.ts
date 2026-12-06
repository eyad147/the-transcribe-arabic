import { FFmpeg } from '@ffmpeg/ffmpeg';
import coreJsUrl from '@ffmpeg/core?url';
import coreWasmUrl from '@ffmpeg/core/wasm?url';
import classWorkerUrl from '@ffmpeg/ffmpeg/worker?worker&url';

export type FfmpegState = 'idle' | 'loading' | 'ready' | 'error';

export class FfmpegLoadError extends Error {
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'FfmpegLoadError';
  }
}

export interface FfmpegProgress {
  /** 0..1 for the currently executing command, or null when unknown. */
  ratio: number | null;
  timeSeconds: number;
}

async function toBlobURL(url: string, mimeType: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new FfmpegLoadError(`Could not download an FFmpeg asset (${response.status}).`);
  }
  const blob = new Blob([await response.arrayBuffer()], { type: mimeType });
  return URL.createObjectURL(blob);
}

/**
 * Single-threaded FFmpeg (no SharedArrayBuffer / COOP-COEP requirement, which
 * GitHub Pages cannot provide). Assets are bundled by Vite so the Pages
 * subpath works without hard-coded URLs.
 */
export class FfmpegService {
  private instance: FFmpeg | null = null;
  private loadingPromise: Promise<FFmpeg> | null = null;
  private logListeners = new Set<(line: string) => void>();
  private progressListeners = new Set<(progress: FfmpegProgress) => void>();
  private state: FfmpegState = 'idle';
  private blobUrls: string[] = [];

  getState(): FfmpegState {
    return this.state;
  }

  isReady(): boolean {
    return this.state === 'ready' && this.instance !== null;
  }

  onLog(listener: (line: string) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  onProgress(listener: (progress: FfmpegProgress) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  async load(onState?: (state: FfmpegState, message?: string) => void): Promise<FFmpeg> {
    if (this.instance && this.state === 'ready') return this.instance;
    if (this.loadingPromise) return this.loadingPromise;

    this.state = 'loading';
    onState?.('loading');

    this.loadingPromise = (async () => {
      try {
        const ffmpeg = new FFmpeg();
        ffmpeg.on('log', ({ message }) => {
          for (const listener of this.logListeners) listener(message);
        });
        ffmpeg.on('progress', ({ progress, time }) => {
          const ratio = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : null;
          for (const listener of this.progressListeners) {
            listener({ ratio, timeSeconds: (time ?? 0) / 1_000_000 });
          }
        });

        // The core must be the ESM build: the Worker loads it with dynamic
        // import. Verified in the Phase 0 browser spike.
        const [coreURL, wasmURL] = await Promise.all([
          toBlobURL(coreJsUrl, 'text/javascript'),
          toBlobURL(coreWasmUrl, 'application/wasm'),
        ]);
        this.blobUrls.push(coreURL, wasmURL);

        await ffmpeg.load({ coreURL, wasmURL, classWorkerURL: classWorkerUrl });
        this.instance = ffmpeg;
        this.state = 'ready';
        onState?.('ready');
        return ffmpeg;
      } catch (error) {
        this.state = 'error';
        this.loadingPromise = null;
        const message =
          error instanceof Error ? error.message : 'FFmpeg could not be loaded in this browser.';
        onState?.('error', message);
        throw new FfmpegLoadError(
          `FFmpeg failed to load: ${message}. Reload the page; if it persists, try another Chromium-based browser.`,
          error,
        );
      }
    })();

    return this.loadingPromise;
  }

  private require(): FFmpeg {
    if (!this.instance || this.state !== 'ready') {
      throw new FfmpegLoadError('FFmpeg is not ready yet.');
    }
    return this.instance;
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    await this.require().writeFile(path, data);
  }

  async readFile(path: string): Promise<Uint8Array> {
    const data = await this.require().readFile(path);
    if (typeof data === 'string') return new TextEncoder().encode(data);
    return new Uint8Array(data);
  }

  async deleteFile(path: string): Promise<void> {
    try {
      await this.require().deleteFile(path);
    } catch {
      // Already gone.
    }
  }

  async exec(args: string[], timeoutSeconds = 600): Promise<number> {
    // `@ffmpeg/ffmpeg` expects a timeout in *milliseconds*; `is_timeout` in the
    // core compares `timeout <= elapsedMs`. Passing seconds made short chunks
    // abort (~1 s real-time budget), which killed conversion of larger chunks.
    return this.require().exec(args, Math.max(1000, Math.round(timeoutSeconds * 1000)));
  }

  /** FFmpeg has no cooperative cancel API: terminate and reload next time. */
  terminate(): void {
    try {
      this.instance?.terminate();
    } catch {
      // ignore
    }
    this.instance = null;
    this.loadingPromise = null;
    this.state = 'idle';
  }

  dispose(): void {
    this.terminate();
    for (const url of this.blobUrls) URL.revokeObjectURL(url);
    this.blobUrls = [];
    this.logListeners.clear();
    this.progressListeners.clear();
  }
}

export const ffmpegService = new FfmpegService();

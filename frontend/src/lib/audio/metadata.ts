import { MAX_SOURCE_DURATION_SECONDS, SUPPORTED_SOURCE_EXTENSIONS } from '@alt/shared';

export class UnsupportedSourceError extends Error {}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

export function isSupportedSource(file: File): boolean {
  const extension = fileExtension(file.name);
  if ((SUPPORTED_SOURCE_EXTENSIONS as readonly string[]).includes(extension)) return true;
  return file.type.startsWith('audio/') || file.type.startsWith('video/');
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv']);

/** True for containers that may carry a video stream and several audio tracks. */
export function isVideoSource(file: File): boolean {
  return file.type.startsWith('video/') || VIDEO_EXTENSIONS.has(fileExtension(file.name));
}

export interface SourceValidation {
  errors: string[];
  warnings: string[];
}

export function validateSourceFile(file: File): SourceValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isSupportedSource(file)) {
    errors.push(
      'Unsupported file type. Use MP3, M4A/AAC, WAV, FLAC, OGG, or an MP4/MOV/WebM/MKV video with an audio track.',
    );
  }
  if (file.size === 0) errors.push('This file is empty.');
  if (file.size > 60 * 1024 * 1024) {
    warnings.push(
      'This file is larger than 60 MB. Processing happens locally, but keep the tab open and expect a longer conversion.',
    );
  }
  return { errors, warnings };
}

export interface MediaMetadata {
  durationSeconds: number;
  hasVideo: boolean;
}

/**
 * Reads duration and whether the container carries video. Browsers decode only
 * metadata here, so even a 100 MB file is cheap to inspect.
 */
export function probeMediaMetadata(file: File): Promise<MediaMetadata> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const element = document.createElement('video');
    let settled = false;

    const cleanup = (): void => {
      element.removeAttribute('src');
      element.load();
      URL.revokeObjectURL(url);
    };
    const fail = (message: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new UnsupportedSourceError(message));
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      const duration = element.duration;
      const hasVideo = element.videoWidth > 0 && element.videoHeight > 0;
      cleanup();
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(
          new UnsupportedSourceError(
            'The browser could not read this file\u2019s duration. Convert it to MP3 with FFmpeg and try again.',
          ),
        );
        return;
      }
      if (duration > MAX_SOURCE_DURATION_SECONDS + 1) {
        reject(
          new UnsupportedSourceError(
            'This recording is longer than 120 minutes, which is outside the supported range.',
          ),
        );
        return;
      }
      resolve({ durationSeconds: duration, hasVideo });
    };

    const timeout = setTimeout(() => fail('Timed out while reading the audio metadata.'), 20_000);
    element.addEventListener('loadedmetadata', () => {
      clearTimeout(timeout);
      finish();
    });
    element.addEventListener('error', () => {
      clearTimeout(timeout);
      fail('This file could not be opened as audio or video.');
    });
    element.preload = 'metadata';
    element.muted = true;
    element.src = url;
    if (isVideoSource(file)) {
      element.load();
    }
  });
}

/** SHA-256 over size, name, and the first/last 64 KB, used to recognise a reselected file. */
export async function fingerprintFile(file: File): Promise<string> {
  const slice = 64 * 1024;
  const head = new Uint8Array(await file.slice(0, Math.min(slice, file.size)).arrayBuffer());
  const tailStart = Math.max(0, file.size - slice);
  const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
  const header = new TextEncoder().encode(
    `${file.name}\u0000${file.size}\u0000${file.lastModified}\u0000`,
  );
  const combined = new Uint8Array(header.byteLength + head.byteLength + tail.byteLength);
  combined.set(header, 0);
  combined.set(head, header.byteLength);
  combined.set(tail, header.byteLength + head.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

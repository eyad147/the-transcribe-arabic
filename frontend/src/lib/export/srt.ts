export interface TimedSegment {
  start: number;
  end: number;
  text: string;
}

/** Formats seconds as an SRT timestamp (HH:MM:SS,mmm). */
export function formatSrtTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const m = totalMinutes % 60;
  const h = Math.floor(totalMinutes / 60);
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export interface SrtChunk {
  index: number;
  /** Chunk start within the recording, in seconds. */
  startOffset: number;
  segments: TimedSegment[];
  /** Characters removed from the chunk prefix during overlap merging. */
  prefixCharsRemoved?: number;
}

export interface SrtOptions {
  /** Extra separation added to the end of each segment (defaults to 0.1 s). */
  minDurationSeconds?: number;
}

/**
 * Builds SRT cues from per-chunk provider segments. Segments that were part of
 * a removed overlap prefix are dropped so the timeline never repeats text.
 * Chunks without segments are ignored — timestamps are never invented.
 */
export function buildSrt(chunks: SrtChunk[], options: SrtOptions = {}): string {
  const minDuration = options.minDurationSeconds ?? 0.1;
  const cues: Array<{ start: number; end: number; text: string }> = [];

  for (const chunk of chunks) {
    const removed = chunk.prefixCharsRemoved ?? 0;
    let charCursor = 0;
    for (const segment of chunk.segments) {
      const segmentStartInChunk = charCursor;
      charCursor += segment.text.length;
      if (!segment.text.trim()) continue;
      if (removed > 0 && segmentStartInChunk + segment.text.length <= removed) continue;

      const segmentStart = chunk.startOffset + Math.max(0, segment.start);
      const segmentEnd = chunk.startOffset + Math.max(segment.start, segment.end);

      let text = segment.text.trim();
      let start = Math.max(0, segmentStart);
      // A segment can straddle the removed overlap prefix. Trim the duplicated
      // head proportionally so the cue timeline never repeats text.
      const skipChars = removed > segmentStartInChunk ? removed - segmentStartInChunk : 0;
      if (skipChars > 0) {
        text = segment.text.slice(skipChars).trim();
        if (!text) continue;
        const perChar = (segmentEnd - segmentStart) / Math.max(1, segment.text.length);
        start = Math.max(0, segmentStart + skipChars * perChar);
      }

      const end = Math.max(segmentEnd, start + minDuration);
      cues.push({ start, end, text });
    }
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);

  return cues
    .map((cue, index) => {
      const body = cue.text.replace(/\r?\n/g, ' ').trim();
      return `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${body}\n`;
    })
    .join('\n');
}

export function canBuildSrt(chunks: Array<{ segments?: TimedSegment[] | null }>): boolean {
  return chunks.length > 0 && chunks.every((chunk) => (chunk.segments?.length ?? 0) > 0);
}

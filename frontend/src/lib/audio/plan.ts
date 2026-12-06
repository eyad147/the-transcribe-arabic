import { MAX_CHUNK_SECONDS, MIN_CHUNK_SECONDS } from '@alt/shared';

export interface PlannedChunk {
  index: number;
  start: number;
  end: number;
  duration: number;
}

export interface PlanOptions {
  durationSeconds: number;
  chunkSeconds: number;
  overlapSeconds: number;
  /** Tiny tails shorter than this are folded into the previous chunk. */
  minTailSeconds?: number;
}

export class PlanError extends Error {}

const roundMs = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * Fixed-duration chunk plan with overlap. Each chunk starts one "stride"
 * (chunk - overlap) after the previous one, so the last `overlapSeconds` of a
 * chunk are re-transcribed at the start of the next one. Overlap text is
 * de-duplicated later by the merger.
 */
export function planChunks(options: PlanOptions): PlannedChunk[] {
  const { durationSeconds, chunkSeconds, overlapSeconds } = options;
  const minTail = options.minTailSeconds ?? 5;

  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new PlanError('Audio duration must be a positive number of seconds.');
  }
  if (!Number.isFinite(chunkSeconds) || chunkSeconds <= 0) {
    throw new PlanError('Chunk length must be a positive number of seconds.');
  }
  if (chunkSeconds < MIN_CHUNK_SECONDS || chunkSeconds > MAX_CHUNK_SECONDS) {
    throw new PlanError(
      `Chunk length must be between ${MIN_CHUNK_SECONDS} and ${MAX_CHUNK_SECONDS} seconds.`,
    );
  }
  if (!Number.isFinite(overlapSeconds) || overlapSeconds < 0 || overlapSeconds >= chunkSeconds) {
    throw new PlanError('Overlap must be zero or greater and smaller than the chunk length.');
  }
  if (minTail < 0 || minTail >= chunkSeconds) {
    throw new PlanError('Minimum tail must be smaller than the chunk length.');
  }

  const chunks: PlannedChunk[] = [];
  let start = 0;
  let guard = 0;

  while (start < durationSeconds - 1e-6) {
    guard += 1;
    if (guard > 10_000) throw new PlanError('Chunk plan exceeded the safety limit.');
    let end = Math.min(start + chunkSeconds, durationSeconds);

    // If only a small tail (at most one overlap window) remains, extend this
    // chunk to the end instead of emitting a nearly-empty extra chunk.
    if (durationSeconds - end > 0 && durationSeconds - end <= overlapSeconds) {
      end = durationSeconds;
    }

    chunks.push({
      index: chunks.length,
      start: roundMs(start),
      end: roundMs(end),
      duration: roundMs(end - start),
    });
    if (end >= durationSeconds - 1e-6) break;
    start = end - overlapSeconds;
  }

  const last = chunks[chunks.length - 1];
  if (last && chunks.length > 1 && last.duration < minTail) {
    chunks.pop();
    const previous = chunks[chunks.length - 1];
    if (previous) {
      previous.end = roundMs(durationSeconds);
      previous.duration = roundMs(previous.end - previous.start);
    }
  }

  return chunks;
}

/** Structural sanity check used before converting audio. */
export function validatePlan(plan: PlannedChunk[], durationSeconds: number): string[] {
  const problems: string[] = [];
  if (plan.length === 0) problems.push('Chunk plan is empty.');
  let expectedIndex = 0;
  for (const [position, chunk] of plan.entries()) {
    if (chunk.index !== expectedIndex) problems.push(`Chunk index ${chunk.index} out of order.`);
    expectedIndex += 1;
    if (!(chunk.end > chunk.start))
      problems.push(`Chunk ${chunk.index} has a non-positive duration.`);
    if (chunk.end > durationSeconds + 0.5)
      problems.push(`Chunk ${chunk.index} ends past the audio.`);
    if (position === 0 && chunk.start > 0.5)
      problems.push('The first chunk does not start at zero.');
    if (position > 0) {
      const previous = plan[position - 1];
      if (previous && chunk.start > previous.end + 0.5) {
        problems.push(`Gap between chunks ${previous.index} and ${chunk.index}.`);
      }
    }
  }
  const last = plan[plan.length - 1];
  if (last && Math.abs(last.end - durationSeconds) > 0.5) {
    problems.push('The plan does not cover the full recording.');
  }
  return problems;
}

export function chunkFileName(index: number, extension: string): string {
  return `chunk-${String(index + 1).padStart(4, '0')}.${extension}`;
}

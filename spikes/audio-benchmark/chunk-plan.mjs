/**
 * Fixed-duration chunk plan with overlap.
 *
 * Semantics used by the pipeline:
 * - chunk i covers [startSec, endSec) of the converted source timeline.
 * - consecutive chunks start `chunkSec - overlapSec` apart, so the tail of one
 *   chunk overlaps the head of the next by exactly `overlapSec`.
 * - the final chunk is clipped to the source duration and may be shorter.
 * - the plan never emits a zero-length chunk and never loops forever.
 */
export function planChunks({ durationSec, chunkSec, overlapSec }) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new RangeError('durationSec must be a positive finite number');
  }
  if (!Number.isFinite(chunkSec) || chunkSec <= 0) {
    throw new RangeError('chunkSec must be a positive finite number');
  }
  if (!Number.isFinite(overlapSec) || overlapSec < 0) {
    throw new RangeError('overlapSec must be zero or a positive finite number');
  }
  if (overlapSec >= chunkSec) {
    throw new RangeError('overlapSec must be smaller than chunkSec');
  }

  const step = chunkSec - overlapSec;
  const round = (n) => Math.round(n * 1000) / 1000;
  const chunks = [];

  for (let index = 0, start = 0; ; index += 1) {
    const end = Math.min(start + chunkSec, durationSec);
    chunks.push({
      index,
      startSec: round(start),
      endSec: round(end),
      durationSec: round(end - start),
      // How much of this chunk is new speech (not repeated by the overlap).
      newAudioSec: round(Math.min(end, start + step) - start),
    });
    if (end >= durationSec - 1e-9) break;
    start += step;
  }

  return chunks;
}

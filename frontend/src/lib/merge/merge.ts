import { scoreTokenPair, tokenize, type TokenSpan } from '../text/normalize';
import type { TimedSegment } from '../export/srt';

export interface MergeChunkInput {
  index: number;
  text: string;
  segments?: TimedSegment[];
}

export interface MergeOptions {
  /** Audio overlap between adjacent chunks, in seconds. */
  overlapSeconds: number;
  /** Rough Arabic lecture speech rate, used to bound the comparison window. */
  wordsPerSecond?: number;
  minMatchTokens?: number;
  /** Minimum average token score required before deleting duplicated words. */
  minDedupeScore?: number;
}

export interface MergeFlag {
  type: 'no_overlap_match' | 'low_confidence_overlap';
  chunks: [number, number];
  message: string;
  matchedTokens: number;
  score: number;
}

export interface MergeDiagnostic {
  pair: [number, number];
  decision: 'deduplicated' | 'kept_both';
  matchTokens: number;
  score: number;
  expectedOverlapTokens: number;
  removedPrefixChars: number;
}

export interface MergedChunk {
  index: number;
  text: string;
  /** Characters removed from the start of the raw chunk text. */
  prefixCharsRemoved: number;
}

export interface MergeResult {
  text: string;
  chunks: MergedChunk[];
  flags: MergeFlag[];
  diagnostics: MergeDiagnostic[];
}

interface Match {
  tokens: number;
  score: number;
}

function scoreWindow(previous: TokenSpan[], next: TokenSpan[], k: number): Match {
  const offset = previous.length - k;
  let total = 0;
  let matched = 0;
  for (let i = 0; i < k; i += 1) {
    const left = previous[offset + i];
    const right = next[i];
    if (!left || !right) continue;
    const result = scoreTokenPair(left, right);
    if (result.score < 0.7) return { tokens: k, score: 0 };
    total += result.score;
    matched += 1;
  }
  return { tokens: k, score: matched === 0 ? 0 : total / matched };
}

function findBestOverlap(
  previousText: string,
  nextText: string,
  expectedTokens: number,
  minTokens: number,
): Match | null {
  const previous = tokenize(previousText);
  const next = tokenize(nextText);
  if (previous.length < minTokens || next.length < minTokens) return null;

  const maxK = Math.min(
    previous.length,
    next.length,
    Math.max(minTokens, Math.ceil(expectedTokens * 2) + 4),
  );

  let best: Match | null = null;
  for (let k = maxK; k >= minTokens; k -= 1) {
    const match = scoreWindow(previous, next, k);
    if (match.score > 0 && (!best || match.score > best.score)) best = match;
  }
  return best;
}

const LEADING_JOIN_NOISE = /^[\s.,،؛;:!?؟…\-–—]+/u;

/**
 * Joins overlapping chunk transcripts conservatively. A duplicated overlap is
 * removed only when the token match is long, complete, and high-confidence.
 * Otherwise both spans are kept and the pair is flagged for manual review.
 */
export function mergeTranscripts(
  inputs: MergeChunkInput[],
  options: MergeOptions,
): MergeResult {
  const wordsPerSecond = options.wordsPerSecond ?? 2.5;
  const minTokens = options.minMatchTokens ?? 3;
  const minDedupeScore = options.minDedupeScore ?? 0.9;
  const expectedTokens = Math.max(1, Math.round(options.overlapSeconds * wordsPerSecond));

  const chunks: MergedChunk[] = inputs.map((input) => ({
    index: input.index,
    text: input.text.trim(),
    prefixCharsRemoved: 0,
  }));
  const flags: MergeFlag[] = [];
  const diagnostics: MergeDiagnostic[] = [];

  for (let position = 1; position < chunks.length; position += 1) {
    const previous = chunks[position - 1];
    const current = chunks[position];
    if (!previous || !current) continue;

    const match = findBestOverlap(previous.text, current.text, expectedTokens, minTokens);
    const pair: [number, number] = [previous.index, current.index];

    if (!match) {
      diagnostics.push({
        pair,
        decision: 'kept_both',
        matchTokens: 0,
        score: 0,
        expectedOverlapTokens: expectedTokens,
        removedPrefixChars: 0,
      });
      const nextTokenCount = tokenize(current.text).length;
      if (nextTokenCount >= minTokens) {
        flags.push({
          type: 'no_overlap_match',
          chunks: pair,
          matchedTokens: 0,
          score: 0,
          message:
            'No confident overlap was found between these chunks. Both were kept; review the join for duplicated or missing speech.',
        });
      }
      continue;
    }

    if (match.score >= minDedupeScore) {
      const nextTokens = tokenize(current.text);
      // A match far longer than the audio overlap can be a chance repetition
      // in lecture speech. Deleting it would silently remove real words, so
      // keep both spans and flag the join instead.
      const longestConfident = Math.max(expectedTokens * 1.5, minTokens + 6);
      if (match.tokens > longestConfident) {
        diagnostics.push({
          pair,
          decision: 'kept_both',
          matchTokens: match.tokens,
          score: Number(match.score.toFixed(3)),
          expectedOverlapTokens: expectedTokens,
          removedPrefixChars: 0,
        });
        flags.push({
          type: 'low_confidence_overlap',
          chunks: pair,
          matchedTokens: match.tokens,
          score: Number(match.score.toFixed(3)),
          message:
            'The overlap match was longer than the audio overlap, so it may be repeated speech rather than duplicated text. Both spans were kept; review the join.',
        });
        continue;
      }

      const keepFrom = nextTokens[match.tokens];
      const cut = keepFrom ? keepFrom.start : current.text.length;
      const remainder = current.text.slice(cut).replace(LEADING_JOIN_NOISE, '');
      const removed = cut;
      current.text = remainder;
      current.prefixCharsRemoved = removed;
      diagnostics.push({
        pair,
        decision: 'deduplicated',
        matchTokens: match.tokens,
        score: Number(match.score.toFixed(3)),
        expectedOverlapTokens: expectedTokens,
        removedPrefixChars: removed,
      });
    } else {
      diagnostics.push({
        pair,
        decision: 'kept_both',
        matchTokens: match.tokens,
        score: Number(match.score.toFixed(3)),
        expectedOverlapTokens: expectedTokens,
        removedPrefixChars: 0,
      });
      flags.push({
        type: 'low_confidence_overlap',
        chunks: pair,
        matchedTokens: match.tokens,
        score: Number(match.score.toFixed(3)),
        message:
          'The overlap match was plausible but not confident enough to delete text. Both spans were kept; review the join.',
      });
    }
  }

  const text = chunks
    .map((chunk) => chunk.text)
    .filter((value) => value.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { text, chunks, flags, diagnostics };
}

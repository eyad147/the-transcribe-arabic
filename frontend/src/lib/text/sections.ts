export interface SectionOptions {
  /** Target words per section (1,500–2,500 in the product requirements). */
  targetWords?: number;
  /** Preceding words supplied to the model as context only. */
  contextWords?: number;
  /** Sections shorter than this are merged into the previous one. */
  minWords?: number;
}

export interface TextSection {
  index: number;
  /** Text that must be cleaned and returned by the model. */
  text: string;
  /** Preceding context, sent for coherence but never included in the output. */
  context: string;
}

export function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

interface WordSpan {
  start: number;
  end: number;
}

function wordSpans(text: string): WordSpan[] {
  const spans: WordSpan[] = [];
  const pattern = /\S+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

const SENTENCE_END = /[.!?؟…۔]["'”»)\]]*$/u;
const CLAUSE_END = /[،؛:,]["'”»)\]]*$/u;

/** Strength of a possible cut after word `index`, judged from source text. */
function boundaryStrength(text: string, spans: WordSpan[], index: number): number {
  const word = text.slice(spans[index]?.start ?? 0, spans[index]?.end ?? 0);
  const nextStart = spans[index + 1]?.start ?? text.length;
  const gap = text.slice(spans[index]?.end ?? 0, nextStart);

  if (/\n[^\S\n]*\n/u.test(gap) || SENTENCE_END.test(word)) return 2;
  if (CLAUSE_END.test(word)) return 1;
  return 0;
}

/**
 * Chooses a cut near `desired` (a word count) without changing the source
 * characters. Sentences and paragraph breaks win when they are close enough;
 * otherwise the split falls on a word boundary.
 */
function chooseCut(text: string, spans: WordSpan[], from: number, desired: number): number {
  const target = Math.min(desired, spans.length);
  if (target >= spans.length) return spans.length;

  const window = Math.max(5, Math.round((target - from) * 0.15));
  let best = target;
  let bestStrength = -1;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (
    let candidate = Math.max(from + 1, target - window);
    candidate <= target + window;
    candidate++
  ) {
    if (candidate >= spans.length) break;
    const strength = boundaryStrength(text, spans, candidate - 1);
    if (strength === 0) continue;
    const distance = Math.abs(candidate - target);
    if (strength > bestStrength || (strength === bestStrength && distance < bestDistance)) {
      best = candidate;
      bestStrength = strength;
      bestDistance = distance;
    }
  }

  return best > from ? best : from + 1;
}

function sliceWords(text: string, spans: WordSpan[], fromWord: number, toWord: number): string {
  if (toWord <= fromWord) return '';
  const first = spans[fromWord];
  const last = spans[toWord - 1];
  if (!first || !last) return '';
  return text.slice(first.start, last.end).trim();
}

/**
 * Splits long text into sections with a read-only preceding context window.
 *
 * The split is character-based: sections are exact slices of the source, so
 * punctuation, paragraph breaks, and Arabic spacing survive word wrapping.
 * The context is never part of a section's `text`, so stitching the cleaned
 * sections cannot duplicate it.
 */
export function splitIntoSections(text: string, options: SectionOptions = {}): TextSection[] {
  const target = options.targetWords ?? 2000;
  const contextWords = options.contextWords ?? 100;
  const minWords = options.minWords ?? 40;

  const spans = wordSpans(text);
  if (spans.length === 0) return [];

  const size = Math.max(50, Math.floor(target));
  const ranges: Array<{ startWord: number; endWord: number }> = [];
  let from = 0;
  while (from < spans.length) {
    const cut = chooseCut(text, spans, from, Math.min(from + size, spans.length));
    ranges.push({ startWord: from, endWord: cut });
    from = cut;
  }

  // Merge a short tail into the previous range before context is computed.
  while (ranges.length > 1) {
    const tail = ranges[ranges.length - 1];
    const previous = ranges[ranges.length - 2];
    if (!tail || !previous || tail.endWord - tail.startWord >= minWords) break;
    ranges.pop();
    previous.endWord = tail.endWord;
  }

  return ranges.map((range, index) => {
    const contextStartWord = Math.max(0, range.startWord - Math.max(0, contextWords));
    return {
      index,
      text: sliceWords(text, spans, range.startWord, range.endWord),
      context:
        range.startWord > contextStartWord
          ? sliceWords(text, spans, contextStartWord, range.startWord)
          : '',
    };
  });
}

/** Joins cleaned sections without adding or duplicating context. */
export function stitchSections(cleanedSections: string[]): string {
  return cleanedSections
    .map((section) => section.trim())
    .filter(Boolean)
    .join('\n\n');
}

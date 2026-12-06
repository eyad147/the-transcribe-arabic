/** Arabic-aware comparison normalisation. Never applied to displayed text. */

const TASHKEEL = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

export function stripDiacritics(text: string): string {
  return text.replace(TASHKEEL, '');
}

/** Unicode-normalise and lowercase, for comparison only. */
export function normalizeArabic(text: string): string {
  return stripDiacritics(text.normalize('NFC'))
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

/** Strict comparison form: keeps ة/ه distinct. */
export function normalizeForMatch(text: string): string {
  return normalizeArabic(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Loose form used only for fuzzy decisions: folds ta marbuta to ha, which is a
 * common transcription difference and must never be treated as an exact match.
 */
export function normalizeFuzzy(text: string): string {
  return normalizeForMatch(text).replace(/ة/g, 'ه');
}

export interface TokenSpan {
  /** Raw token exactly as it appears in the source text. */
  raw: string;
  /** Strict comparison form. */
  normalized: string;
  /** Fuzzy comparison form. */
  fuzzy: string;
  /** Character offset of the first character in the source text. */
  start: number;
  /** Character offset just past the token. */
  end: number;
}

const TOKEN_PATTERN = /[\p{L}\p{N}\p{M}]+/gu;

/** Tokenises Arabic and mixed Arabic-English text while preserving spans. */
export function tokenize(text: string): TokenSpan[] {
  const tokens: TokenSpan[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    tokens.push({
      raw,
      normalized: normalizeForMatch(raw),
      fuzzy: normalizeFuzzy(raw),
      start,
      end: start + raw.length,
    });
  }
  return tokens;
}

/** Levenshtein distance with an early exit when it exceeds `limit`. */
export function levenshtein(a: string, b: string, limit = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const previous = new Array<number>(b.length + 1);
  const current = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) previous[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i;
    let rowMin = current[0] as number;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(
        (previous[j] as number) + 1,
        (current[j - 1] as number) + 1,
        (previous[j - 1] as number) + cost,
      );
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > limit) return limit + 1;
    for (let j = 0; j <= b.length; j += 1) previous[j] = current[j] as number;
  }
  return previous[b.length] as number;
}

/** 1 = identical, 0 = entirely different. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - levenshtein(a, b, longest) / longest;
}

export interface TokenScore {
  score: number;
  kind: 'exact' | 'variant' | 'fuzzy' | 'mismatch';
}

export function scoreTokenPair(a: TokenSpan, b: TokenSpan): TokenScore {
  if (a.normalized === b.normalized && a.normalized.length > 0) {
    return { score: 1, kind: 'exact' };
  }
  if (a.fuzzy === b.fuzzy && a.fuzzy.length > 0) {
    return { score: 0.9, kind: 'variant' };
  }
  const minLength = Math.min(a.fuzzy.length, b.fuzzy.length);
  if (minLength >= 4) {
    const ratio = similarity(a.fuzzy, b.fuzzy);
    if (ratio >= 0.8) return { score: ratio, kind: 'fuzzy' };
  }
  return { score: 0, kind: 'mismatch' };
}

import { describe, expect, it } from 'vitest';
import {
  levenshtein,
  normalizeArabic,
  normalizeForMatch,
  normalizeFuzzy,
  similarity,
  stripDiacritics,
  tokenize,
} from './normalize';

describe('Arabic normalisation (comparison only)', () => {
  it('removes tashkeel and tatweel', () => {
    expect(stripDiacritics('مُحَاضَرَة')).toBe('محاضرة');
    expect(stripDiacritics('محـــاضرة')).toBe('محاضرة');
  });

  it('folds alef variants and ya', () => {
    expect(normalizeArabic('أحمد إبراهيم آمال')).toBe('احمد ابراهيم امال');
    expect(normalizeArabic('على')).toBe('علي');
  });

  it('keeps ta marbuta distinct in strict mode and folds it only in fuzzy mode', () => {
    expect(normalizeForMatch('جامعة')).toBe('جامعة');
    expect(normalizeFuzzy('جامعة')).toBe(normalizeFuzzy('جامعه'));
  });

  it('drops punctuation for matching but keeps words', () => {
    expect(normalizeForMatch('الدرس الأول، ثم الثاني!')).toBe('الدرس الاول ثم الثاني');
  });
});

describe('tokenizer', () => {
  it('preserves raw text and spans', () => {
    const text = 'الدرس الأول: 42% من الطلاب (Arabic-English)';
    const tokens = tokenize(text);
    expect(tokens.map((token) => token.raw)).toEqual([
      'الدرس',
      'الأول',
      '42',
      'من',
      'الطلاب',
      'Arabic',
      'English',
    ]);
    expect(text.slice(tokens[0]?.start, tokens[0]?.end)).toBe('الدرس');
    expect(tokens[1]?.normalized).toBe('الاول');
  });

  it('returns nothing for punctuation-only input', () => {
    expect(tokenize('، ؛ !؟')).toEqual([]);
  });
});

describe('similarity', () => {
  it('computes edit distance', () => {
    expect(levenshtein('كتاب', 'كتاب')).toBe(0);
    expect(levenshtein('كتاب', 'كتب')).toBe(1);
    expect(similarity('كتاب', 'كتاب')).toBe(1);
    expect(similarity('hello', 'hallo')).toBeGreaterThan(0.7);
  });

  it('exits early above the limit', () => {
    expect(levenshtein('abcdefgh', 'zyxwvuts', 2)).toBeGreaterThan(2);
  });
});

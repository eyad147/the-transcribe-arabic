import { describe, expect, it } from 'vitest';
import { countWords, splitIntoSections, stitchSections } from './sections';

function longText(words: number): string {
  return Array.from({ length: words }, (_, index) => `كلمة${index}`).join(' ');
}

describe('clean-up sectioning', () => {
  it('keeps short text as one section with no context', () => {
    const sections = splitIntoSections('نص قصير للمحاضرة', { targetWords: 2000 });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.context).toBe('');
  });

  it('splits long text on the target size without losing words', () => {
    const source = longText(5000);
    const sections = splitIntoSections(source, { targetWords: 2000, contextWords: 100 });
    expect(sections).toHaveLength(3);
    expect(sections[1]?.text.split(' ')).toHaveLength(2000);
    const rejoined = sections.map((section) => section.text).join(' ');
    expect(rejoined).toBe(source);
  });

  it('provides the preceding tail as context only', () => {
    const source = longText(4200);
    const sections = splitIntoSections(source, { targetWords: 2000, contextWords: 100 });
    expect(sections[1]?.context.split(' ')).toHaveLength(100);
    expect(sections[1]?.context.endsWith('كلمة1999')).toBe(true);
    expect(sections[1]?.text.startsWith('كلمة2000')).toBe(true);
    expect(sections[2]?.context.endsWith('كلمة3999')).toBe(true);
  });

  it('merges a short trailing section into the previous one', () => {
    const source = longText(2020);
    const sections = splitIntoSections(source, { targetWords: 2000, minWords: 40 });
    expect(sections).toHaveLength(1);
    expect(sections[0]?.text.split(' ')).toHaveLength(2020);
  });

  it('stitches cleaned sections without duplicating context', () => {
    const first = 'نص القسم الأول.';
    const second = 'نص القسم الثاني.';
    expect(stitchSections([first, second])).toBe(`${first}\n\n${second}`);
    expect(stitchSections(['  ', ''])).toBe('');
  });

  it('preserves punctuation and paragraph breaks instead of rejoining words', () => {
    const source = 'قال الشيخ: «العلمُ نورٌ».\n\nثم قال: يعني، هذا مثال.\n\nوهكذا.';
    const sections = splitIntoSections(source);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.text).toBe(source);
    expect(sections[0]?.text).toContain('«العلمُ نورٌ».');
    expect(sections[0]?.text).toContain('\n\n');
    expect(sections[0]?.text).not.toContain('» .');
  });

  it('prefers a nearby sentence boundary without losing source text', () => {
    const source = Array.from(
      { length: 2400 },
      (_, index) => `كلمة${index}${index % 50 === 49 ? '.' : ''}`,
    ).join(' ');
    const sections = splitIntoSections(source, { targetWords: 2000 });
    expect(sections).toHaveLength(2);
    expect(sections[0]?.text.endsWith('.')).toBe(true);
    expect(sections.map((section) => section.text).join(' ')).toBe(source);
  });

  it('returns no sections for blank input', () => {
    expect(splitIntoSections('   \n  ')).toEqual([]);
  });

  it('counts words', () => {
    expect(countWords('واحد اثنان  ثلاثة')).toBe(3);
    expect(countWords('')).toBe(0);
  });
});

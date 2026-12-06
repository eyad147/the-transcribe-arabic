import { describe, expect, it } from 'vitest';
import { mergeTranscripts, type MergeChunkInput } from './merge';

const OPTIONS = { overlapSeconds: 8, wordsPerSecond: 2.5, minMatchTokens: 3 };

function chunks(...texts: string[]): MergeChunkInput[] {
  return texts.map((text, index) => ({ index, text }));
}

describe('Arabic-aware overlap merging', () => {
  it('removes an exact duplicated overlap', () => {
    const result = mergeTranscripts(
      chunks(
        'بدأنا المحاضرة بالحديث عن الطاقة الحرارية وتحولاتها في الأنظمة',
        'الطاقة الحرارية وتحولاتها في الأنظمة ثم انتقلنا إلى القانون الأول',
      ),
      OPTIONS,
    );
    expect(result.text).toBe(
      'بدأنا المحاضرة بالحديث عن الطاقة الحرارية وتحولاتها في الأنظمة ثم انتقلنا إلى القانون الأول',
    );
    expect(result.chunks[1]?.prefixCharsRemoved).toBeGreaterThan(0);
    expect(result.flags).toEqual([]);
    expect(result.diagnostics[0]?.decision).toBe('deduplicated');
  });

  it('handles minor spelling variation and ta-marbuta/ha differences', () => {
    const result = mergeTranscripts(
      chunks(
        'هذه التجربة في كلية الهندسة تعتمد على قياس درجة الحرارة',
        'كليه الهندسه تعتمد علي قياس درجه الحراره ثم نسجل النتائج',
      ),
      OPTIONS,
    );
    expect(result.text).not.toContain('كليه الهندسه تعتمد علي قياس درجه الحراره ثم نسجل النتائج');
    expect(result.text.endsWith('ثم نسجل النتائج')).toBe(true);
    expect(result.flags).toEqual([]);
  });

  it('keeps English technical terms and punctuation intact', () => {
    const result = mergeTranscripts(
      chunks(
        'ثم نستخدم الـ machine learning في تحليل البيانات، وهذا مهم',
        'machine learning في تحليل البيانات، وهذا مهم جدًا للمشروع',
      ),
      OPTIONS,
    );
    expect(result.text).toBe(
      'ثم نستخدم الـ machine learning في تحليل البيانات، وهذا مهم جدًا للمشروع',
    );
    expect(result.text).toContain('machine learning');
  });

  it('keeps both spans and flags a low-confidence match', () => {
    const result = mergeTranscripts(
      chunks(
        'هذه التجربة في كلية الهندسة تعتمد على قياس درجة الحرارة',
        'كليه الهندسه تعتمد علي قياس درجه الحراره ثم نسجل النتائج',
      ),
      { ...OPTIONS, minDedupeScore: 0.99 },
    );
    expect(result.flags.length).toBe(1);
    expect(result.flags[0]?.type).toBe('low_confidence_overlap');
    expect(result.text).toContain('هذه التجربة');
    expect(result.text).toContain('ثم نسجل النتائج');
    expect(result.diagnostics[0]?.decision).toBe('kept_both');
  });

  it('flags no-match boundaries instead of deleting speech', () => {
    const result = mergeTranscripts(
      chunks(
        'انتهى الحديث عن الفصل الأول وبدأنا موضوعا جديدا تماما',
        'موضوع مختلف كليا عن السابق ويتحدث عن تاريخ الفنون',
      ),
      OPTIONS,
    );
    expect(result.text).toContain('انتهى الحديث');
    expect(result.text).toContain('موضوع مختلف');
    expect(result.flags[0]?.type).toBe('no_overlap_match');
    expect(result.diagnostics[0]?.decision).toBe('kept_both');
  });

  it('does not treat short common phrases as duplicates', () => {
    const result = mergeTranscripts(chunks('شكرا', 'شكرا جزيلا'), {
      ...OPTIONS,
      minMatchTokens: 3,
    });
    expect(result.text).toBe('شكرا شكرا جزيلا');
  });

  it('never mutates the input objects', () => {
    const input = chunks('واحد اثنان ثلاثة أربعة', 'ثلاثة أربعة خمسة ستة');
    mergeTranscripts(input, OPTIONS);
    expect(input[1]?.text).toBe('ثلاثة أربعة خمسة ستة');
  });

  it('joins many chunks without duplicating overlaps', () => {
    const result = mergeTranscripts(
      chunks(
        'الجملة الأولى تشرح المفهوم الأساسي للمحاضرة اليوم',
        'المفهوم الأساسي للمحاضرة اليوم وننتقل للمثال التطبيقي',
        'وننتقل للمثال التطبيقي الذي يوضح الفكرة عمليا',
      ),
      OPTIONS,
    );
    expect(result.text).toBe(
      'الجملة الأولى تشرح المفهوم الأساسي للمحاضرة اليوم وننتقل للمثال التطبيقي الذي يوضح الفكرة عمليا',
    );
    expect(result.flags).toEqual([]);
    expect(result.chunks[2]?.prefixCharsRemoved).toBeGreaterThan(0);
  });

  it('keeps both spans when a match is far longer than the audio overlap', () => {
    const repeated = Array.from({ length: 35 }, (_, index) => `كلمة${index}`).join(' ');
    const result = mergeTranscripts(
      chunks(`مقدمة قصيرة ثم ${repeated}`, `${repeated} ثم استمرار جديد`),
      OPTIONS,
    );
    expect(result.flags[0]?.type).toBe('low_confidence_overlap');
    expect(result.diagnostics[0]?.decision).toBe('kept_both');
    expect(result.text).toContain('ثم استمرار جديد');
  });

  it('records diagnostics for each adjacent pair', () => {
    const result = mergeTranscripts(
      chunks('ألف باء تاء ثاء', 'ثاء جيم حاء خاء', 'خاء دال ذال راء'),
      {
        ...OPTIONS,
        minMatchTokens: 1,
      },
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.every((diagnostic) => diagnostic.expectedOverlapTokens > 0)).toBe(
      true,
    );
  });
});

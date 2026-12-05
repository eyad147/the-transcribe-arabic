import { describe, expect, it } from 'vitest';
import { buildTxt, exportFileName, sanitizeExportName } from './txt';
import { buildSrt, canBuildSrt, formatSrtTime } from './srt';
import { buildDocxBlob, buildParagraphs, detectDirection } from './docx';

describe('TXT export', () => {
  it('writes a titled UTF-8 document', () => {
    const text = 'المحاضرة الأولى\nنتحدث عن الطاقة.';
    expect(buildTxt({ title: 'محاضرة', text })).toBe(`محاضرة\n\n${text}\n`);
  });

  it('appends a footer and normalises newlines', () => {
    const output = buildTxt({ text: 'سطر\r\nثان', footer: 'Verbatim' });
    expect(output).toBe('سطر\nثان\n\nVerbatim\n');
  });

  it('sanitises export file names', () => {
    expect(sanitizeExportName('lecture: 1/2 * final?')).toBe('lecture- 1-2 - final-');
    expect(sanitizeExportName('   ')).toBe('transcript');
    expect(exportFileName('محاضرة 1', 'verbatim', 'txt')).toBe('محاضرة 1 - verbatim.txt');
  });
});

describe('SRT export', () => {
  it('formats cue timestamps', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000');
    expect(formatSrtTime(3661.5)).toBe('01:01:01,500');
    expect(formatSrtTime(-3)).toBe('00:00:00,000');
  });

  it('applies chunk offsets and drops merged overlap prefixes', () => {
    const output = buildSrt([
      {
        index: 0,
        startOffset: 0,
        segments: [
          { start: 0, end: 2, text: 'الجزء الأول' },
          { start: 2, end: 4, text: 'ثم الثاني' },
        ],
      },
      {
        index: 1,
        startOffset: 892,
        prefixCharsRemoved: 'ثم الثاني'.length,
        segments: [
          { start: 0, end: 2, text: 'ثم الثاني' },
          { start: 2, end: 5, text: 'والثالث' },
        ],
      },
    ]);
    expect(output).toContain('1\n00:00:00,000 --> 00:00:02,000\nالجزء الأول');
    expect(output).toContain('00:00:02,000 --> 00:00:04,000\nثم الثاني');
    expect(output).toContain('00:14:54,000 --> 00:14:57,000\nوالثالث');
    expect(output.match(/ثم الثاني/g)).toHaveLength(1);
  });

  it('never invents cues when segments are absent', () => {
    const output = buildSrt([
      { index: 0, startOffset: 0, segments: [] },
      { index: 1, startOffset: 900, segments: [] },
    ]);
    expect(output).toBe('');
    expect(canBuildSrt([{ segments: [] }])).toBe(false);
    expect(canBuildSrt([{ segments: [{ start: 0, end: 1, text: 'x' }] }])).toBe(true);
  });

  it('orders cues and enforces a minimum duration', () => {
    const output = buildSrt([
      {
        index: 0,
        startOffset: 0,
        segments: [
          { start: 5, end: 5, text: 'لاحق' },
          { start: 1, end: 2, text: 'أول' },
        ],
      },
    ]);
    expect(output.indexOf('أول')).toBeLessThan(output.indexOf('لاحق'));
    expect(output).toContain('00:00:05,000 --> 00:00:05,100');
  });
});

describe('DOCX export', () => {
  it('detects paragraph direction', () => {
    expect(detectDirection('هذا نص عربي')).toBe('rtl');
    expect(detectDirection('This is English text')).toBe('ltr');
    expect(detectDirection('الطاقة Energy')).toBe('rtl');
    expect(detectDirection('Energy الطاقة')).toBe('ltr');
    expect(detectDirection('This is English text', 'rtl')).toBe('rtl');
  });

  it('builds a paragraph per line, preserving blanks', () => {
    const paragraphs = buildParagraphs('سطر أول\n\nسطر ثان');
    expect(paragraphs).toHaveLength(3);
  });

  it('packs a real DOCX archive', async () => {
    const blob = await buildDocxBlob({
      title: 'محاضرة الطاقة',
      text: 'الطاقة الحرارية تنتقل من الجسم الأسخن إلى الأبرد.\nEnergy flows spontaneously.',
      footer: 'Verbatim transcript',
    });
    expect(blob.type).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(500);
    expect(String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0)).toBe('PK');
  });
});

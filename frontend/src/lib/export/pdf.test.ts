import { describe, expect, it } from 'vitest';
import { renderPdfHtml, renderPdfParagraphs } from './pdf';

const FONT_URL = 'fonts/amiri/Amiri-Regular.ttf';

function printHtml(text: string, direction: 'auto' | 'rtl' | 'ltr' = 'auto'): string {
  return renderPdfHtml({
    title: 'محاضرة synthetic',
    text,
    direction,
    footer: 'Verbatim transcript',
    fontUrl: FONT_URL,
  });
}

describe('PDF print export', () => {
  it('preserves Arabic, mixed-language, numeric, punctuation, diacritic, and uncertainty content', () => {
    const source = [
      'المحاضرة الأولى English code-switching 123 ١٢٣، punctuation!',
      'هَذَا نص عربي والطاقة الحرارية تنتقل إلى الأبرد.',
      'الفرق بين ة وه، والألف أإآ، والتطويل ـ.',
      '[غير واضح] Lecture 2: Arabic + English; 100%.',
    ].join('\n');
    expect(renderPdfParagraphs(source).map((paragraph) => paragraph.text)).toEqual(
      source.split('\n'),
    );
    const html = printHtml(source);
    expect(html).toContain('المحاضرة الأولى English code-switching 123 ١٢٣، punctuation!');
    expect(html).toContain('هَذَا نص عربي والطاقة الحرارية تنتقل إلى الأبرد.');
    expect(html).toContain('[غير واضح] Lecture 2: Arabic + English; 100%.');
  });

  it('does not trim, reorder, drop blank lines, or add content; only normalizes line endings', () => {
    const source = '  محاضرة  \r\n\r\nEnglish \t text\rFinal line\r\n';
    const expected = ['  محاضرة  ', '', 'English \t text', 'Final line', ''];
    expect(renderPdfParagraphs(source).map((paragraph) => paragraph.text)).toEqual(expected);
    expect(renderPdfParagraphs('')).toEqual([]);
  });

  it('uses first-strong-character direction per paragraph and honors explicit RTL/LTR overrides', () => {
    const paragraphs = renderPdfParagraphs(
      'الطاقة Arabic first\nEnergy الطاقة first\n123\n',
      'auto',
    );
    expect(paragraphs.map((paragraph) => paragraph.dir)).toEqual(['rtl', 'ltr', 'ltr', 'ltr']);
    expect(renderPdfParagraphs('English\nالطاقة', 'rtl').every((p) => p.dir === 'rtl')).toBe(true);
    expect(renderPdfParagraphs('English\nالطاقة', 'ltr').every((p) => p.dir === 'ltr')).toBe(true);
  });

  it('emits valid UTF-8 print HTML with a locally embedded Arabic font and BiDi print CSS', () => {
    const html = printHtml('الطاقة Energy 123');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('@font-face');
    expect(html).toContain('font-family: ArabicLecture');
    expect(html).toContain(`src: url("${FONT_URL}") format("truetype");`);
    expect(html).toContain('font-weight: 400');
    expect(html).toContain('dir="auto"');
    expect(html).toContain('unicode-bidi: plaintext');
    expect(html).toContain('text-align: start');
    expect(html).toContain('white-space: pre-wrap');
    expect(html).toContain('page-break-inside: avoid');
    expect(html).toContain('@page');
    expect(html).not.toContain('https://');
    expect(html).not.toContain('http://');
  });

  it('uses explicit document direction and per-paragraph direction correctly', () => {
    expect(printHtml('English\nالطاقة', 'rtl')).toContain('dir="rtl"');
    expect(printHtml('English\nالطاقة', 'rtl')).toContain(
      '<p class="transcript-line" dir="rtl">English</p>',
    );
    expect(printHtml('English\nالطاقة', 'ltr')).toContain(
      '<p class="transcript-line" dir="ltr">الطاقة</p>',
    );
    expect(printHtml('English', 'auto')).toContain('dir="auto"');
  });

  it('escapes markup in title, transcript, and footer without dropping the original escaped text', () => {
    const html = renderPdfHtml({
      title: '<b title="x">محاضرة</b> & 1',
      text: '<script>alert("x")</script>\nArabic & English > 0',
      footer: '<i>Verbatim</i> & unchanged',
      fontUrl: FONT_URL,
      printTitle: 'safe"name',
    });
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).toContain('Arabic &amp; English &gt; 0');
    expect(html).toContain('&lt;b title=&quot;x&quot;&gt;محاضرة&lt;/b&gt; &amp; 1');
    expect(html).toContain('&lt;i&gt;Verbatim&lt;/i&gt; &amp; unchanged');
    expect(html).toContain('<title>safe&quot;name</title>');
  });
});

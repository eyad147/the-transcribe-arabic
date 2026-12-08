import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { renderPdfHtml } from '../frontend/src/lib/export/pdf';

const SAMPLE = [
  'المحاضرة الأولى English code-switching 123 ١٢٣، punctuation!',
  'هَذَا نص عربي والطاقة الحرارية تنتقل إلى الأبرد.',
  'الفرق بين ة وه، والألف أإآ، والتطويل ـ.',
  'Lecture 2: Arabic + English; 100%. [غير واضح]',
].join('\n');

test('renders Arabic shaping, BiDi, mixed direction, and print PDF with embedded Amiri', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const fontUrl = new URL('/fonts/amiri/Amiri-Regular.ttf', 'http://localhost:5173').toString();
  await page.setContent(
    renderPdfHtml({
      title: 'محاضرة PDF synthetic',
      text: SAMPLE,
      direction: 'auto',
      footer: 'Verbatim transcript',
      fontUrl,
      printTitle: 'synthetic-pdf-export',
    }),
  );

  const fontLoaded = await page.evaluate(async () => {
    await document.fonts.load('12pt ArabicLecture', 'أميري Energy 123');
    await document.fonts.ready;
    return document.fonts.check('12pt ArabicLecture', 'أميري Energy 123');
  });
  expect(fontLoaded).toBe(true);

  const rendered = await page.evaluate(() => ({
    rootDir: document.documentElement.dir,
    paragraphs: Array.from(document.querySelectorAll<HTMLParagraphElement>('.transcript-line')).map(
      (paragraph) => ({
        text: paragraph.textContent,
        dir: paragraph.dir,
        unicodeBidi: getComputedStyle(paragraph).unicodeBidi,
        fontFamily: getComputedStyle(paragraph).fontFamily,
      }),
    ),
  }));
  expect(rendered.rootDir).toBe('auto');
  expect(rendered.paragraphs.map((paragraph) => paragraph.text)).toEqual(SAMPLE.split('\n'));
  expect(rendered.paragraphs[0]?.dir).toBe('rtl');
  expect(rendered.paragraphs[1]?.dir).toBe('rtl');
  expect(rendered.paragraphs[3]?.dir).toBe('ltr');
  expect(rendered.paragraphs.every((paragraph) => paragraph.unicodeBidi === 'plaintext')).toBe(
    true,
  );
  expect(rendered.paragraphs[0]?.fontFamily).toContain('ArabicLecture');

  const screenshotPath = testInfo.outputPath('pdf-rendering.png');
  const pdfPath = testInfo.outputPath('pdf-rendering.pdf');
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await page.pdf({
    path: pdfPath,
    format: 'A4',
    margin: { top: '18mm', right: '18mm', bottom: '18mm', left: '18mm' },
    printBackground: true,
    preferCSSPageSize: true,
  });

  const pdf = await readFile(pdfPath, 'latin1');
  expect(pdf.startsWith('%PDF-')).toBe(true);
  expect(pdf).toContain('Amiri');
  expect(pdf).toContain('FontFile2');
  expect(pdf).toContain('ToUnicode');
});

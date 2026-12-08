import { detectDirection, type Direction } from './docx';

export interface PdfDocument {
  title?: string;
  text: string;
  direction?: Direction;
  /** Optional small footer line identifying the transcript version. */
  footer?: string;
}

export interface PrintPdfOptions extends PdfDocument {
  /** Same-origin URL for the embedded Amiri Regular font. */
  fontUrl: string;
  /** Suggested document name used by the browser's print-to-PDF dialog. */
  printTitle?: string;
}

export interface PdfParagraph {
  text: string;
  dir: 'rtl' | 'ltr';
  blank: boolean;
}

const PRINT_CSS = `
@font-face {
  font-family: ArabicLecture;
  src: url(__FONT_URL__) format("truetype");
  font-style: normal;
  font-weight: 400;
  font-display: block;
}

@page {
  size: A4;
  margin: 18mm;
}

html {
  color: #111827;
  background: #ffffff;
  font-family: ArabicLecture, serif;
  -webkit-font-smoothing: antialiased;
}

body {
  margin: 0;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.pdf-document {
  max-width: 100%;
  margin: 0;
  padding: 0;
}

h1 {
  margin: 0 0 1.1em;
  font-size: 18pt;
  font-weight: 400;
  line-height: 1.45;
  page-break-after: avoid;
  break-after: avoid;
}

.transcript-line {
  margin: 0 0 0.55em;
  padding: 0;
  font-size: 12pt;
  line-height: 1.9;
  text-align: start;
  unicode-bidi: plaintext;
  white-space: pre-wrap;
  orphans: 3;
  widows: 3;
}

.transcript-line[dir="rtl"] { text-align: right; }
.transcript-line[dir="ltr"] { text-align: left; }
.transcript-line.blank { margin-bottom: 0.55em; }

footer {
  margin-top: 1.5em;
  padding-top: 0.55em;
  border-top: 1px solid #d1d5db;
  color: #4b5563;
  font-size: 9pt;
  page-break-inside: avoid;
  break-inside: avoid;
  unicode-bidi: plaintext;
}
`;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** CSS string escaping for the trusted generated font URL. */
function escapeCssString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ')
    .replace(/\)/g, '\\)')
    .replace(/\(/g, '\\(')
    .replace(/</g, '\\3C ')
    .replace(/>/g, '\\3E ');
}

/** Split without trimming or changing any transcript characters. */
export function renderPdfParagraphs(text: string, direction: Direction = 'auto'): PdfParagraph[] {
  if (text.length === 0) return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return lines.map((line) => ({
    text: line,
    dir: detectDirection(line, direction),
    blank: line.trim().length === 0,
  }));
}

export function renderPdfHtml(options: PrintPdfOptions): string {
  const direction = options.direction ?? 'auto';
  const title = options.title?.trim() || 'Transcript';
  const printTitle = options.printTitle?.trim() || title;
  const titleDirection = detectDirection(title, direction);
  const rootDirection = direction === 'auto' ? 'auto' : direction;
  const paragraphs = renderPdfParagraphs(options.text, direction)
    .map((paragraph) => {
      const className = paragraph.blank ? 'transcript-line blank' : 'transcript-line';
      return `<p class="${className}" dir="${paragraph.dir}">${escapeHtml(paragraph.text)}</p>`;
    })
    .join('\n');
  const footer = options.footer?.trim()
    ? `<footer dir="auto">${escapeHtml(options.footer.trim())}</footer>`
    : '';
  const css = PRINT_CSS.replace('__FONT_URL__', () => `"${escapeCssString(options.fontUrl)}"`);

  return `<!doctype html>
<html lang="ar" dir="${rootDirection}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(printTitle)}</title>
<style>${css}</style>
</head>
<body dir="${rootDirection}">
<main class="pdf-document" dir="${rootDirection}">
<h1 dir="${titleDirection}">${escapeHtml(title)}</h1>
${paragraphs}
${footer}
</main>
</body>
</html>`;
}

function removePrintFrame(frame: HTMLIFrameElement): void {
  frame.remove();
}

/**
 * Prints a clean, UTF-8 print view. Choose “Save as PDF” in the browser print
 * dialog; no transcript content is generated, summarized, reordered, or changed.
 */
export async function printPdf(options: PrintPdfOptions): Promise<void> {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.position = 'fixed';
  frame.style.left = '-10000px';
  frame.style.top = '0';
  frame.style.width = '1px';
  frame.style.height = '1px';
  frame.style.border = '0';
  frame.style.visibility = 'hidden';
  document.body.append(frame);

  const printDocument = frame.contentDocument;
  const printWindow = frame.contentWindow;
  if (!printDocument || !printWindow) {
    removePrintFrame(frame);
    throw new Error('Could not create the PDF print view.');
  }

  try {
    printDocument.open();
    printDocument.write(renderPdfHtml(options));
    printDocument.close();
    printDocument.title = options.printTitle?.trim() || options.title?.trim() || 'Transcript';

    // Wait for the local Arabic + Latin font before opening the print dialog.
    await printDocument.fonts.ready;
    const loadedFonts = await printDocument.fonts.load('12pt ArabicLecture', 'أميري Energy 123');
    if (loadedFonts.length === 0) throw new Error('Could not load the embedded Amiri font.');
    await printDocument.fonts.ready;
    printWindow.addEventListener('afterprint', () => removePrintFrame(frame), { once: true });
    printWindow.focus();
    printWindow.print();
  } catch (caught) {
    removePrintFrame(frame);
    throw caught;
  }
}

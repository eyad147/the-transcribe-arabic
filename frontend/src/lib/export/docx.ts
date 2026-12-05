import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
  type ISectionOptions,
} from 'docx';

export type Direction = 'auto' | 'rtl' | 'ltr';

const ARABIC_LETTER = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

/** First-strong-character direction detection for mixed Arabic-English text. */
export function detectDirection(text: string, override: Direction = 'auto'): 'rtl' | 'ltr' {
  if (override !== 'auto') return override;
  const arabicIndex = text.search(ARABIC_LETTER);
  const latinIndex = text.search(/[A-Za-z]/);
  if (arabicIndex === -1) return 'ltr';
  if (latinIndex === -1) return 'rtl';
  return arabicIndex < latinIndex ? 'rtl' : 'ltr';
}

export function buildParagraphs(text: string, direction: Direction = 'auto'): Paragraph[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const paragraphs: Paragraph[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      paragraphs.push(new Paragraph({ text: '', spacing: { after: 120 } }));
      continue;
    }
    const rtl = detectDirection(trimmed, direction) === 'rtl';
    paragraphs.push(
      new Paragraph({
        bidirectional: rtl,
        alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { after: 160, line: 360 },
        children: [
          new TextRun({
            text: trimmed,
            rightToLeft: rtl,
            size: 24,
          }),
        ],
      }),
    );
  }
  return paragraphs;
}

export interface DocxOptions {
  title?: string;
  text: string;
  direction?: Direction;
  /** Optional small footer line (e.g. transcript version). */
  footer?: string;
}

export function buildDocxDocument(options: DocxOptions): Document {
  const direction = options.direction ?? 'auto';
  const children: Paragraph[] = [];

  if (options.title?.trim()) {
    const titleRtl = detectDirection(options.title, direction) === 'rtl';
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        bidirectional: titleRtl,
        alignment: titleRtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
        spacing: { after: 240 },
        children: [new TextRun({ text: options.title.trim(), rightToLeft: titleRtl, bold: true })],
      }),
    );
  }

  children.push(...buildParagraphs(options.text, direction));

  if (options.footer?.trim()) {
    children.push(
      new Paragraph({
        spacing: { before: 240 },
        children: [new TextRun({ text: options.footer.trim(), italics: true, size: 18 })],
      }),
    );
  }

  const section: ISectionOptions = {
    properties: {
      page: {
        margin: { top: 720, bottom: 720, left: 720, right: 720 },
      },
    },
    children,
  };

  return new Document({
    creator: 'Arabic Lecture Transcriber',
    title: options.title?.trim() || 'Transcript',
    sections: [section],
  });
}

/** Packed DOCX blob, ready for download. Uses the browser-safe `toBlob` path (no Node Buffer). */
export async function buildDocxBlob(options: DocxOptions): Promise<Blob> {
  const blob = await Packer.toBlob(buildDocxDocument(options));
  return blob;
}

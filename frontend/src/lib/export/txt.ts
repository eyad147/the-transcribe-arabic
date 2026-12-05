export interface TxtDocument {
  title?: string;
  text: string;
  /** Optional footer note, e.g. "Verbatim transcript — 2026-12-05". */
  footer?: string;
}

/** UTF-8 plain-text export. No BOM: viewers and editors detect UTF-8 reliably. */
export function buildTxt(document: TxtDocument): string {
  const parts: string[] = [];
  if (document.title?.trim()) parts.push(document.title.trim());
  parts.push(document.text.replace(/\r\n/g, '\n').trim());
  if (document.footer?.trim()) parts.push(document.footer.trim());
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/** Replaces code points that are invalid in Windows file names. */
function stripInvalidFileNameChars(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f || '<>:"/\\|?*'.includes(char) ? '-' : char;
  }
  return out;
}

/** Removes characters that are invalid in Windows file names. */
export function sanitizeExportName(name: string, fallback = 'transcript'): string {
  const cleaned = stripInvalidFileNameChars(name.normalize('NFKC'))
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function exportFileName(baseName: string, suffix: string, extension: string): string {
  const safeBase = sanitizeExportName(baseName);
  const safeSuffix = sanitizeExportName(suffix, '');
  const stem = safeSuffix ? `${safeBase} - ${safeSuffix}` : safeBase;
  return `${stem}.${extension.replace(/^\./, '')}`;
}

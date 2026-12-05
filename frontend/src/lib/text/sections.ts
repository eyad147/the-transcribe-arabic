export interface SectionOptions {
  /** Target words per section (1,500–2,500 in the product requirements). */
  targetWords?: number;
  /** Preceding words supplied to the model as context only. */
  contextWords?: number;
  /** Sections shorter than this are merged into the previous one. */
  minWords?: number;
}

export interface TextSection {
  index: number;
  /** Text that must be cleaned and returned by the model. */
  text: string;
  /** Preceding context, sent for coherence but never included in the output. */
  context: string;
}

export function countWords(text: string): number {
  return text.split(/\s+/u).filter(Boolean).length;
}

/**
 * Splits long text into sections with a read-only preceding context window.
 * The context is never part of a section's `text`, so stitching the cleaned
 * sections cannot duplicate it.
 */
export function splitIntoSections(text: string, options: SectionOptions = {}): TextSection[] {
  const target = options.targetWords ?? 2000;
  const contextWords = options.contextWords ?? 100;
  const minWords = options.minWords ?? 40;

  const words = text.split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];

  const size = Math.max(50, Math.floor(target));
  const sections: Array<{ words: string[] }> = [];
  for (let offset = 0; offset < words.length; offset += size) {
    sections.push({ words: words.slice(offset, offset + size) });
  }

  const tail = sections[sections.length - 1];
  if (sections.length > 1 && tail && tail.words.length < minWords) {
    sections.pop();
    const previous = sections[sections.length - 1];
    if (previous) previous.words.push(...tail.words);
  }

  const result: TextSection[] = [];
  for (const [index, section] of sections.entries()) {
    const previous = sections[index - 1];
    const context = previous ? previous.words.slice(-Math.max(0, contextWords)).join(' ') : '';
    result.push({ index, text: section.words.join(' '), context });
  }
  return result;
}

/** Joins cleaned sections without adding or duplicating context. */
export function stitchSections(cleanedSections: string[]): string {
  return cleanedSections
    .map((section) => section.trim())
    .filter(Boolean)
    .join('\n\n');
}

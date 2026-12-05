import { MIN_CLEAN_TEXT_CHARS, type CleanRequest } from '@alt/shared';
import { splitIntoSections, stitchSections, type SectionOptions } from './sections';

export interface CleanupClient {
  clean(request: CleanRequest): Promise<{
    text: string;
    model: string;
    meta: { truncated: boolean };
  }>;
}

export interface CleanupOptions extends SectionOptions {
  /** Dialect hint for the prompt, e.g. "Egyptian Arabic". */
  dialect?: string;
  signal?: AbortSignal;
  onProgress?: (completedSections: number, totalSections: number) => void;
}

export interface CleanupResult {
  text: string;
  model: string;
  sectionCount: number;
  truncated: boolean;
}

/**
 * Cleans a transcript section by section. Each section is sent with its
 * preceding context as prompt-only material, so the stitched result never
 * duplicates the context window.
 */
export async function cleanupTranscript(
  client: CleanupClient,
  text: string,
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  const sections = splitIntoSections(text, options);
  if (sections.length === 0) {
    return { text: '', model: 'none', sectionCount: 0, truncated: false };
  }

  const cleaned: string[] = [];
  let model = '';
  let truncated = false;

  for (const [position, section] of sections.entries()) {
    if (options.signal?.aborted) throw new Error('Clean-up was cancelled.');
    // The endpoint rejects bodies below the schema minimum, so short tails are
    // passed through unchanged rather than failing the whole clean-up.
    if (section.text.length < MIN_CLEAN_TEXT_CHARS) {
      cleaned.push(section.text);
      options.onProgress?.(position + 1, sections.length);
      continue;
    }
    const response = await client.clean({
      text: section.text,
      ...(section.context ? { context: section.context } : {}),
      ...(options.dialect ? { dialect: options.dialect } : {}),
    });
    cleaned.push(response.text);
    model = response.model;
    truncated = truncated || response.meta.truncated;
    options.onProgress?.(position + 1, sections.length);
  }

  return {
    text: stitchSections(cleaned),
    model,
    sectionCount: sections.length,
    truncated,
  };
}

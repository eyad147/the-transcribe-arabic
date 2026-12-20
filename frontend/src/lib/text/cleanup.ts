import {
  DEFAULT_AI_SYSTEM_PROMPT,
  MAX_CLEAN_OUTLINE_CHARS,
  MAX_CLEAN_TEXT_CHARS,
  MIN_CLEAN_TEXT_CHARS,
  type CleanRequest,
} from '@alt/shared';
import { splitIntoSections, stitchSections, type SectionOptions } from './sections';

export interface CleanupClient {
  clean(
    request: CleanRequest,
  ): Promise<{ text: string; model: string; meta: { truncated: boolean } }>;
}

export interface CleanupOptions extends SectionOptions {
  /** Dialect hint for the prompt, e.g. "Egyptian Arabic". */
  dialect?: string;
  /**
   * The exact system prompt sent to the AI as the sole system instruction
   * (trimmed); required by the shared schema — callers must supply the Settings
   * prompt. The built-in DEFAULT_AI_SYSTEM_PROMPT runs the lecture pipeline;
   * any custom prompt uses generic Send-to-AI mode (raw calls only).
   */
  cleanPrompt?: string;
  signal?: AbortSignal;
  onProgress?: (completedSections: number, totalSections: number) => void;
  /** Maximum characters sent in one outline or appendix request. */
  batchChars?: number;
  /**
   * Backoff delays (ms) between retries of a transiently failed provider
   * call; the number of entries caps the retries. Defaults to a patient
   * schedule sized for slow models (gemini-3.8-flash demand spikes can last
   * over a minute). Tests pass zeroes.
   */
  retryDelaysMs?: readonly number[];
}

export interface CleanupResult {
  text: string;
  model: string;
  sectionCount: number;
  truncated: boolean;
  /** Pass 1 outline, kept so callers can inspect the structural plan. */
  outline: string;
}

const GLOSSARY_HEADING = '## المسرد';
const REVIEW_HEADING = '## قائمة المراجعة النصية';

/**
 * Generic Send-to-AI section size in words. Live tests showed the provider
 * compresses a 2,000-word section to ~35% but a 500-word section to ~57-66%
 * (manually edited gold lectures retain ~50%), so custom prompts re-split at
 * this size regardless of the caller's `targetWords`.
 */
const GENERIC_SECTION_WORDS = 500;

/**
 * Chunks an arbitrary string without dropping punctuation. It prefers a
 * sentence/paragraph boundary in the last part of the window, then whitespace.
 */
function chunkTextByChars(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return text.trim() ? [text.trim()] : [];

  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + maxChars);
    if (end < text.length) {
      const minimum = offset + Math.floor(maxChars * 0.6);
      const window = text.slice(minimum, end);
      const matches = [...window.matchAll(/[.!?؟…۔]|\n|\s/gu)];
      const last = matches[matches.length - 1];
      if (last && last.index !== undefined) end = minimum + last.index + last[0].length;
    }
    const chunk = text.slice(offset, end).trim();
    if (chunk) chunks.push(chunk);
    offset = end;
  }
  return chunks;
}

function batchSections(sections: string[], maxChars: number): string[] {
  const limit = Math.max(MIN_CLEAN_TEXT_CHARS, Math.floor(maxChars));
  const batches: string[] = [];
  let current: string[] = [];
  let currentChars = 0;

  const flush = (): void => {
    const text = current.join('\n\n').trim();
    if (text) batches.push(text);
    current = [];
    currentChars = 0;
  };

  for (const section of sections) {
    const trimmed = section.trim();
    if (!trimmed) continue;
    if (trimmed.length > limit) {
      flush();
      batches.push(...chunkTextByChars(trimmed, limit));
      continue;
    }
    const added = trimmed.length + (current.length > 0 ? 2 : 0);
    if (current.length > 0 && currentChars + added > limit) flush();
    current.push(trimmed);
    currentChars += added;
  }
  flush();
  return batches;
}

function dedupeLines(text: string): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const key = line.trim();
    if (!key) {
      lines.push('');
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line.trimEnd());
  }
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Pass 1 partial outlines are merged into one de-duplicated outline. */
function mergeOutlineParts(parts: string[]): string {
  const merged = dedupeLines(parts.join('\n'));
  if (merged.length <= MAX_CLEAN_OUTLINE_CHARS) return merged;
  const cut = merged.lastIndexOf('\n', MAX_CLEAN_OUTLINE_CHARS);
  return merged.slice(0, cut > MAX_CLEAN_OUTLINE_CHARS / 2 ? cut : MAX_CLEAN_OUTLINE_CHARS).trim();
}

interface AppendixParts {
  glossary: string;
  review: string;
}

function parseAppendixParts(text: string): AppendixParts | null {
  const glossaryAt = text.indexOf(GLOSSARY_HEADING);
  const reviewAt = text.indexOf(REVIEW_HEADING);
  if (glossaryAt < 0 || reviewAt < 0 || reviewAt < glossaryAt) return null;
  return {
    glossary: text.slice(glossaryAt + GLOSSARY_HEADING.length, reviewAt).trim(),
    review: text.slice(reviewAt + REVIEW_HEADING.length).trim(),
  };
}

function combineAppendices(parts: string[]): string {
  const normalized = parts.map((part) => part.trim()).filter(Boolean);
  if (normalized.length === 0) return '';
  if (normalized.length === 1) return normalized[0] ?? '';

  const parsed = normalized.map(parseAppendixParts);
  if (parsed.every((part): part is AppendixParts => part !== null)) {
    const glossary = dedupeLines(parsed.map((part) => part.glossary).join('\n'));
    const review = dedupeLines(parsed.map((part) => part.review).join('\n'));
    const blocks: string[] = [];
    if (glossary) blocks.push(`${GLOSSARY_HEADING}\n\n${glossary}`);
    if (review) blocks.push(`${REVIEW_HEADING}\n\n${review}`);
    if (blocks.length > 0) return blocks.join('\n\n');
  }

  return normalized.join('\n\n');
}

/**
 * Detects an appendices response that echoes the cleaned body instead of
 * returning only the glossary/review sections. Appending such an echo would
 * duplicate the whole transcript in the saved clean text.
 */
function looksLikeEcho(candidate: string, body: string): boolean {
  const normalize = (value: string): string => value.replace(/\s+/gu, ' ').trim();
  const head = normalize(candidate).slice(0, 300);
  return head.length >= 100 && normalize(body).includes(head);
}

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Clean-up was cancelled.');
}

/**
 * Provider-call failures worth retrying for a slow model: the Worker already
 * retries upstream a few times within seconds, which is not enough patience
 * for gemini-3.6-flash demand spikes (observed to last over a minute). One
 * failed section must not abort a long clean-up and discard every section
 * completed so far, so cleanup retries transient failures with backoff.
 * Duck-typed on the ApiError shape (status/code) so this module stays
 * independent of the API client; plain Errors and non-transient 4xx
 * (invalid request, unauthorized, blocked, ...) propagate immediately.
 * `provider_invalid_response` (empty/unreadable 200) is transient here
 * because gemini-3.6-flash occasionally returns STOP with no content parts.
 */
const TRANSIENT_CLEAN_CODES: ReadonlySet<string> = new Set([
  'provider_timeout',
  'provider_network_error',
  'provider_rate_limited',
  'provider_unavailable',
  'provider_invalid_response',
  'server_error',
]);

/** Default backoff between retries of one provider call (3 retries). */
const CLEAN_RETRY_DELAYS_MS: readonly number[] = [5_000, 20_000, 60_000];

function isTransientCleanError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  if (typeof code === 'string' && TRANSIENT_CLEAN_CODES.has(code)) return true;
  return typeof status === 'number' && (status === 0 || status === 408 || status === 429 || status >= 500);
}

function delayMilliseconds(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (milliseconds <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function callClean(
  client: CleanupClient,
  request: CleanRequest,
  options: CleanupOptions,
): Promise<{ text: string; model: string; meta: { truncated: boolean } }> {
  const delays = options.retryDelaysMs ?? CLEAN_RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    ensureNotAborted(options.signal);
    try {
      return await client.clean(request);
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isTransientCleanError(error)) throw error;
      await delayMilliseconds(delay, options.signal);
    }
  }
}

/**
 * Generic Send-to-AI mode for custom Settings prompts: the system prompt is
 * the only instruction, so the user message is the text only (`raw` phase, no
 * outline/section/appendices routing). A text that fits one section is sent
 * in a single call; longer texts are mapped per section and the cleaned
 * sections are stitched in order. There is deliberately no final reduce
 * pass: sending the combined cleaned text through the same instruction
 * again would double-compress long lectures into digests. The prompt
 * therefore applies per section on long lectures (a global instruction like
 * "send me 3 points only" applies per section there, and to the whole text
 * only within a single section).
 */
async function cleanupGeneric(
  client: CleanupClient,
  trimmed: string,
  sections: ReturnType<typeof splitIntoSections>,
  cleanPrompt: string,
  options: CleanupOptions,
): Promise<CleanupResult> {
  if (sections.length <= 1) {
    ensureNotAborted(options.signal);
    const response = await callClean(client, { text: trimmed, phase: 'raw', cleanPrompt }, options);
    options.onProgress?.(sections.length, sections.length);
    return {
      text: response.text,
      model: response.model || 'none',
      sectionCount: sections.length,
      truncated: response.meta.truncated,
      outline: '',
    };
  }

  const outputs: string[] = [];
  let model = '';
  let truncated = false;
  for (const [position, section] of sections.entries()) {
    ensureNotAborted(options.signal);
    if (section.text.length < MIN_CLEAN_TEXT_CHARS) {
      outputs.push(section.text);
      options.onProgress?.(position + 1, sections.length);
      continue;
    }
    const response = await callClean(
      client,
      { text: section.text, phase: 'raw', cleanPrompt },
      options,
    );
    outputs.push(response.text);
    model = response.model || model;
    truncated = truncated || response.meta.truncated;
    options.onProgress?.(position + 1, sections.length);
  }

  return {
    text: stitchSections(outputs),
    model: model || 'none',
    sectionCount: sections.length,
    truncated,
    outline: '',
  };
}

/**
 * Runs the Arabic lecture clean-up pipeline in three passes:
 *
 * 1. Pass 1 asks for the headings and logical segment plan (`outline`).
 * 2. Pass 2 cleans one source slice at a time, with the full outline as the
 *    only structural context. Previous slices are never re-sent or rewritten.
 * 3. A final pass appends the glossary and the textual review list.
 *
 * Every pass sends `options.cleanPrompt` (trimmed) as the sole system
 * instruction; the server appends nothing to it. The shared request schema
 * requires a non-empty prompt, so an empty one fails fast before any provider
 * call rather than producing a partial, invalid request.
 *
 * The input text is never mutated. The caller stores the result in the `clean`
 * field; the verbatim transcript stays byte-for-byte unchanged.
 */
export async function cleanupTranscript(
  client: CleanupClient,
  text: string,
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  ensureNotAborted(options.signal);
  const trimmed = text.trim();
  if (!trimmed) {
    return { text: '', model: 'none', sectionCount: 0, truncated: false, outline: '' };
  }

  const sections = splitIntoSections(text, options);
  if (sections.length === 0) {
    return { text: '', model: 'none', sectionCount: 0, truncated: false, outline: '' };
  }

  // A short transcript cannot satisfy the endpoint's minimum body length and
  // must not be sent through the model at all.
  if (trimmed.length < MIN_CLEAN_TEXT_CHARS) {
    return { text, model: 'none', sectionCount: sections.length, truncated: false, outline: '' };
  }

  // The Settings prompt is the only system instruction the provider receives,
  // and the shared request schema requires it. Fail before the first request so
  // an empty prompt never causes an invalid payload or partial provider spend.
  const cleanPrompt = options.cleanPrompt?.trim();
  if (!cleanPrompt) {
    throw new Error('Set a system prompt in Settings before sending to AI.');
  }

  // Only the built-in default prompt uses the lecture pipeline below. Any
  // custom Settings prompt is a generic Send-to-AI instruction and must not be
  // overridden by outline/section/appendices phase routing.
  if (cleanPrompt !== DEFAULT_AI_SYSTEM_PROMPT) {
    const genericSections = splitIntoSections(trimmed, {
      ...options,
      targetWords: GENERIC_SECTION_WORDS,
    });
    return cleanupGeneric(client, trimmed, genericSections, cleanPrompt, options);
  }

  const batchChars = Math.min(options.batchChars ?? MAX_CLEAN_TEXT_CHARS, MAX_CLEAN_TEXT_CHARS);
  let model = '';
  let truncated = false;

  const outlineBatches =
    trimmed.length <= batchChars
      ? [trimmed]
      : batchSections(
          sections.map((section) => section.text),
          batchChars,
        );
  const outlineParts: string[] = [];
  for (const batch of outlineBatches) {
    ensureNotAborted(options.signal);
    if (batch.length < MIN_CLEAN_TEXT_CHARS) continue;
    const response = await callClean(
      client,
      {
        text: batch,
        phase: 'outline',
        ...(options.dialect ? { dialect: options.dialect } : {}),
        cleanPrompt,
      },
      options,
    );
    if (response.text.trim()) outlineParts.push(response.text);
    model = response.model || model;
    truncated = truncated || response.meta.truncated;
  }
  const outline = mergeOutlineParts(outlineParts);

  const cleaned: string[] = [];
  for (const [position, section] of sections.entries()) {
    ensureNotAborted(options.signal);
    // Short tails pass through unchanged; the endpoint rejects tiny bodies.
    if (section.text.length < MIN_CLEAN_TEXT_CHARS) {
      cleaned.push(section.text);
      options.onProgress?.(position + 1, sections.length);
      continue;
    }
    const response = await callClean(
      client,
      {
        text: section.text,
        phase: 'section',
        ...(outline ? { outline } : {}),
        ...(options.dialect ? { dialect: options.dialect } : {}),
        cleanPrompt,
        sectionIndex: position + 1,
        sectionCount: sections.length,
      },
      options,
    );
    cleaned.push(response.text);
    model = response.model || model;
    truncated = truncated || response.meta.truncated;
    options.onProgress?.(position + 1, sections.length);
  }

  const merged = stitchSections(cleaned);

  // Appendices are generated from the merged clean text only, never from the
  // verbatim source, so the glossary cannot introduce unsupported terms.
  let appendices = '';
  if (merged.length >= MIN_CLEAN_TEXT_CHARS) {
    const appendixBatches = batchSections(
      cleaned.filter((section) => section.trim().length > 0),
      batchChars,
    );
    const parts: string[] = [];
    for (const batch of appendixBatches) {
      ensureNotAborted(options.signal);
      if (batch.length < MIN_CLEAN_TEXT_CHARS) continue;
      const response = await callClean(
        client,
        {
          text: batch,
          phase: 'appendices',
          ...(outline ? { outline } : {}),
          ...(options.dialect ? { dialect: options.dialect } : {}),
          cleanPrompt,
        },
        options,
      );
      if (response.text.trim()) parts.push(response.text);
      model = response.model || model;
      truncated = truncated || response.meta.truncated;
    }
    const combinedAppendices = combineAppendices(parts);
    // Never append an appendices response that merely echoes the cleaned body.
    appendices = looksLikeEcho(combinedAppendices, merged) ? '' : combinedAppendices;
  }

  return {
    text: appendices ? `${merged}\n\n---\n\n${appendices}` : merged,
    model: model || 'none',
    sectionCount: sections.length,
    truncated,
    outline,
  };
}

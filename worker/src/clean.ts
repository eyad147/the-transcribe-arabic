import {
  ERROR_MESSAGES,
  LIMITS,
  cleanRequestSchema,
  type CleanSuccessResponse,
  type ErrorCode,
} from '@alt/shared';
import type { Env } from './env';
import { HttpError, jsonResponse } from './http';

/**
 * Documented stable default. Google explicitly deprecates model ids, so the
 * value is deployment configuration (`GEMINI_MODEL`) with this as the fallback.
 * Verified against ai.google.dev/gemini-api/docs/models on 2026-12-05.
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

export const CLEANUP_SYSTEM_INSTRUCTION = [
  'You are a careful copy editor for verbatim Arabic university-lecture transcripts.',
  'The transcript may mix Modern Standard Arabic, Egyptian or other Arabic dialects, and English technical terms.',
  '',
  'Your only job:',
  '1. Fix punctuation and sentence boundaries.',
  '2. Split the text into readable paragraphs.',
  '3. Correct only obvious automatic-speech-recognition typos when the intended word is unambiguous.',
  '4. Keep English words, acronyms, formulas, names, numbers, and code-switching exactly as written.',
  '',
  'Hard rules:',
  '- Never summarize, paraphrase, shorten, translate, or reorder content.',
  '- Never remove repetitions, filler words, self-corrections, examples, or technical detail.',
  '- Never invent words or content that is not in the input.',
  '- If a word or phrase is ambiguous, keep it unchanged rather than guessing.',
  '- Preserve the original wording and dialect as much as possible.',
  '',
  'Return only the cleaned transcript text. No preamble, no comments, no markdown fences, no explanations.',
].join('\n');

export interface CleanDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

interface GeminiPart {
  text?: unknown;
  thought?: unknown;
}

interface GeminiCandidate {
  content?: { parts?: GeminiPart[] };
  finishReason?: string;
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: string };
}

function buildUserPrompt(text: string, context?: string, dialect?: string): string {
  const lines: string[] = [];
  if (dialect) lines.push(`Dialect hint (context only): ${dialect}`);
  if (context) lines.push(`Lecture context (context only, do not insert): ${context}`);
  if (lines.length > 0) lines.push('');
  lines.push('Transcript to clean:', text);
  return lines.join('\n');
}

export async function handleClean(
  request: Request,
  env: Env,
  cors: Record<string, string>,
  requestId: string,
  deps: CleanDeps = {},
): Promise<Response> {
  if (!env.GEMINI_API_KEY) {
    throw new HttpError(
      503,
      'cleanup_disabled',
      'Text clean-up is disabled because GEMINI_API_KEY is not configured.',
    );
  }

  // Bounded JSON body: the schema caps text length, and this caps the raw
  // request before it is parsed so an oversized body is rejected cheaply.
  const maxBodyBytes = LIMITS.maxCleanTextChars * 4 + 8 * 1024;
  const declared = request.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBodyBytes) {
    throw new HttpError(413, 'text_too_large', ERROR_MESSAGES.text_too_large);
  }

  const raw = await request.text();
  if (raw.length > maxBodyBytes) {
    throw new HttpError(413, 'text_too_large', ERROR_MESSAGES.text_too_large);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body must be JSON.');
  }

  const parsed = cleanRequestSchema.safeParse(json);
  if (!parsed.success) {
    const tooLong = raw.length > 200_000;
    throw new HttpError(
      400,
      tooLong ? 'text_too_large' : 'invalid_request',
      ERROR_MESSAGES[tooLong ? 'text_too_large' : 'invalid_request'],
    );
  }

  const started = (deps.now ?? Date.now)();
  const model = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const base =
    env.ALLOW_DEV_UPSTREAM === '1' && env.GEMINI_BASE_URL
      ? env.GEMINI_BASE_URL
      : DEFAULT_GEMINI_BASE;
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('timeout')),
    deps.timeoutMs ?? 120_000,
  );
  const signal =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;

  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: CLEANUP_SYSTEM_INSTRUCTION }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: buildUserPrompt(parsed.data.text, parsed.data.context, parsed.data.dialect) },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.15,
          topP: 0.9,
          maxOutputTokens: 8192,
        },
      }),
      signal,
    });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new HttpError(504, 'provider_timeout', 'The clean-up provider timed out.');
    }
    throw new HttpError(502, 'provider_network_error', 'Could not reach the clean-up provider.');
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const status = response.status;
    await response.body?.cancel().catch(() => undefined);
    const retryAfterRaw = response.headers.get('retry-after');
    const retryAfter =
      retryAfterRaw && /^\d+$/.test(retryAfterRaw) ? Number(retryAfterRaw) : undefined;
    const code: ErrorCode =
      status === 401 || status === 403
        ? 'provider_auth_failed'
        : status === 429
          ? 'provider_rate_limited'
          : status >= 500
            ? 'provider_unavailable'
            : 'provider_bad_request';
    throw new HttpError(
      code === 'provider_rate_limited' ? 429 : status >= 500 ? 503 : 502,
      code,
      undefined,
      retryAfter,
    );
  }

  let payload: GeminiResponse;
  try {
    payload = (await response.json()) as GeminiResponse;
  } catch {
    throw new HttpError(
      502,
      'provider_invalid_response',
      'The clean-up provider returned invalid JSON.',
    );
  }

  const blockReason = payload.promptFeedback?.blockReason;
  const candidate = payload.candidates?.[0];
  const finishReason = candidate?.finishReason;
  if (blockReason || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT') {
    throw new HttpError(422, 'cleanup_blocked', 'The clean-up provider blocked this text.');
  }

  const text = (candidate?.content?.parts ?? [])
    .filter((part) => part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('')
    .trim();

  if (!text) {
    throw new HttpError(
      502,
      'provider_invalid_response',
      'The clean-up provider returned no text.',
    );
  }

  const result: CleanSuccessResponse = {
    ok: true,
    model,
    text,
    meta: {
      inputChars: parsed.data.text.length,
      outputChars: text.length,
      elapsedMs: (deps.now ?? Date.now)() - started,
      truncated: finishReason === 'MAX_TOKENS',
    },
    requestId,
  };

  return jsonResponse(result, 200, cors);
}

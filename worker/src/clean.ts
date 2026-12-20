import {
  ERROR_MESSAGES,
  LIMITS,
  MAX_CLEAN_PROMPT_CHARS,
  cleanRequestSchema,
  type CleanRequest,
  type CleanSuccessResponse,
  type ErrorCode,
} from '@alt/shared';
import type { Env } from './env';
import { HttpError, jsonResponse } from './http';
import { parseRetryAfter } from './providers';

/**
 * Documented stable default. Google explicitly deprecates model ids, so the
 * value is deployment configuration (`GEMINI_MODEL`) with this as the fallback.
 * Verified against ai.google.dev/gemini-api/docs/models on 2026-12-05.
 * gemini-3.6-flash is much slower per call than gemini-3.5-flash-lite
 * (observed tens of seconds per 500-word section, with occasional
 * max-token stops, vs ~3s), so the upstream budget below is sized for it:
 * one shared deadline across all retry attempts.
 * Cloudflare imposes no wall-clock limit on HTTP-triggered Workers while the
 * client stays connected, and fetch waiting does not count against CPU time,
 * so a long model call is safe here as long as the browser waits longer
 * (frontend clean timeout exceeds this budget with headroom).
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash';

/** Total upstream budget in ms, shared across retry attempts (not per attempt). */
export const CLEAN_UPSTREAM_TIMEOUT_MS = 900_000;
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

export interface CleanDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  /** Test hooks for bounded retry timing. */
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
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

/**
 * The app-supplied Settings prompt is the sole system instruction; the Worker
 * appends nothing to it.
 */
export function buildCleanupSystemInstruction(cleanPrompt: string): string {
  return cleanPrompt.trim();
}

function buildUserPrompt(request: CleanRequest): string {
  const { text, context, dialect, phase, outline, sectionIndex, sectionCount } = request;

  // Generic Send-to-AI mode: the user message is the text only. The Settings
  // system prompt is the sole instruction the model receives.
  if (phase === 'raw') return text;

  const lines: string[] = [];
  if (dialect) lines.push(`تلميح اللهجة (للسياق فقط): ${dialect}`);

  if (phase === 'outline') {
    lines.push(
      'المطلوب الآن: المرحلة الأولى (Pass 1) — المخطط العام فقط.',
      'أعد العناوين الرئيسية والفرعية المتوازية بدون ترقيم، وقسّم التفريغ إلى مقاطع منطقية متتابعة.',
      'لا تُفرّغ المحتوى ولا تعِد كتابته في هذه المرحلة.',
      '',
      'التفريغ الخام:',
      text,
    );
    return lines.join('\n');
  }

  if (phase === 'appendices') {
    lines.push(
      'المطلوب الآن: المسرد وقائمة المراجعة النصية فقط بعد اكتمال تحرير جميع المقاطع.',
      'أعد القسمين بالعنوانين الآتيين حرفيًا، دون إعادة كتابة المتن ودون أي قسم آخر:',
      '"## المسرد" ثم "## قائمة المراجعة النصية".',
      'نفّذ الفحص الذاتي على هذين القسمين قبل الإخراج.',
    );
    if (outline) lines.push('', 'المخطط العام الكامل (مرجع للسياق فقط):', outline);
    lines.push('', 'النص المحرر الكامل:', text);
    return lines.join('\n');
  }

  if (outline) lines.push('المخطط العام الكامل (مرجع للسياق فقط):', outline, '');
  if (context) lines.push(`سياق سابق (مرجع فقط، لا تعده ولا تلخصه): ${context}`, '');
  if (sectionIndex !== undefined && sectionCount !== undefined) {
    lines.push(
      `هذه شريحة التفريغ رقم ${sectionIndex} من ${sectionCount}. حرّر هذه الشريحة فقط.`,
      'أعد محتوى هذه الشريحة فقط وفق قالب الإخراج، دون تكرار المخطط العام كاملًا.',
      'لا تضف قسمي "## المسرد" أو "## قائمة المراجعة النصية" في هذه المرحلة؛ سيتم إلحاقهما بعد دمج جميع المقاطع.',
      sectionIndex === 1
        ? 'يمكنك إضافة عنوان الدرس العام مرة واحدة في بداية هذه الشريحة الأولى.'
        : 'لا تعِد كتابة عنوان الدرس العام ولا المخطط العام.',
      '',
    );
  }
  lines.push('شريحة التفريغ الخاصة بهذا المقطع فقط:', text);
  return lines.join('\n');
}

const CLEAN_MAX_ATTEMPTS = 3;
const CLEAN_RETRY_BASE_MS = 1_000;
const CLEAN_RETRY_MAX_MS = 30_000;

function isRetryableUpstreamStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function retryDelayMilliseconds(
  attempt: number,
  retryAfterSeconds: number | undefined,
  random: () => number,
): number {
  if (retryAfterSeconds !== undefined) {
    return Math.min(CLEAN_RETRY_MAX_MS, Math.max(0, retryAfterSeconds * 1000));
  }
  const exponential = Math.min(CLEAN_RETRY_MAX_MS, CLEAN_RETRY_BASE_MS * 2 ** (attempt - 1));
  const jitter = Math.min(250, exponential) * Math.min(1, Math.max(0, random()));
  return Math.min(CLEAN_RETRY_MAX_MS, exponential + jitter);
}

function sleepMilliseconds(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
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
  const maxBodyBytes = LIMITS.maxCleanTextChars * 4 + MAX_CLEAN_PROMPT_CHARS * 4 + 8 * 1024;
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
    deps.timeoutMs ?? CLEAN_UPSTREAM_TIMEOUT_MS,
  );
  const signal =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;

  let response: Response;
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const upstreamBody = JSON.stringify({
      systemInstruction: {
        parts: [{ text: buildCleanupSystemInstruction(parsed.data.cleanPrompt) }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: buildUserPrompt(parsed.data) }],
        },
      ],
      generationConfig: {
        temperature: 0.15,
        topP: 0.9,
        maxOutputTokens: 65_536,
      },
    });
    // Success is judged on the parsed text, not just HTTP 200: models such
    // as gemini-3.6-flash occasionally return STOP with only thought parts
    // (observed live: 591 thought tokens, zero content parts), which must be
    // retried like a transient 5xx instead of failing the section. Safety
    // blocks are final and never retried.
    let attempt = 1;
    let lastText = '';
    let lastPayload: GeminiResponse | null = null;
    for (;;) {
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY,
          },
          body: upstreamBody,
          signal,
        });
      } catch (error) {
        const name = (error as { name?: string } | null)?.name;
        if (name === 'AbortError' || name === 'TimeoutError') {
          throw new HttpError(504, 'provider_timeout', 'The clean-up provider timed out.');
        }
        throw new HttpError(
          502,
          'provider_network_error',
          'Could not reach the clean-up provider.',
        );
      }

      if (response.ok) {
        let payload: GeminiResponse;
        try {
          payload = (await response.json()) as GeminiResponse;
        } catch {
          payload = {};
        }
        const candidate = payload.candidates?.[0];
        const finishReason = candidate?.finishReason;
        if (
          payload.promptFeedback?.blockReason ||
          finishReason === 'SAFETY' ||
          finishReason === 'PROHIBITED_CONTENT'
        ) {
          throw new HttpError(422, 'cleanup_blocked', 'The clean-up provider blocked this text.');
        }
        const attemptText = (candidate?.content?.parts ?? [])
          .filter((part) => part.thought !== true && typeof part.text === 'string')
          .map((part) => part.text as string)
          .join('')
          .trim();
        if (attemptText) {
          lastPayload = payload;
          lastText = attemptText;
          break;
        }
        lastPayload = payload;
        lastText = '';
        if (attempt >= CLEAN_MAX_ATTEMPTS || signal.aborted) break;
        const sleep = deps.sleep ?? sleepMilliseconds;
        await sleep(retryDelayMilliseconds(attempt, undefined, deps.random ?? Math.random));
        attempt += 1;
        continue;
      }
      if (attempt >= CLEAN_MAX_ATTEMPTS || !isRetryableUpstreamStatus(response.status)) break;
      if (signal.aborted) break;

      const retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));
      await response.body?.cancel().catch(() => undefined);
      const sleep = deps.sleep ?? sleepMilliseconds;
      await sleep(retryDelayMilliseconds(attempt, retryAfterSeconds, deps.random ?? Math.random));
      attempt += 1;
    }
    if (lastPayload !== null) {
      if (!lastText) {
        throw new HttpError(
          502,
          'provider_invalid_response',
          'The clean-up provider returned no text.',
        );
      }
      const finishReason = lastPayload.candidates?.[0]?.finishReason;
      const result: CleanSuccessResponse = {
        ok: true,
        model,
        text: lastText,
        meta: {
          inputChars: parsed.data.text.length,
          outputChars: lastText.length,
          elapsedMs: (deps.now ?? Date.now)() - started,
          truncated: finishReason === 'MAX_TOKENS',
        },
        requestId,
      };
      return jsonResponse(result, 200, cors);
    }
  } finally {
    clearTimeout(timeout);
  }

  const status = response.status;
  await response.body?.cancel().catch(() => undefined);
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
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

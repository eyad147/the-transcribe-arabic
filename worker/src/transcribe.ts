import {
  MAX_AUDIO_BYTES,
  REQUEST_HEADERS,
  isAcceptedAudioMime,
  isValidOpaqueId,
  normalizeMimeType,
  parseLanguage,
  sanitizeFilename,
  type ErrorCode,
  type TranscribeSuccessResponse,
} from '@alt/shared';
import type { Env } from './env';
import { HttpError, jsonResponse } from './http';
import {
  ByteLimitExceededError,
  buildMultipartBody,
  createBoundary,
  limitBytes,
  multipartContentType,
  readBoundedBytes,
  streamMultipartBody,
  type ByteCounter,
} from './multipart';
import {
  ProviderResponseError,
  languageField,
  mapUpstreamFailure,
  parseProviderResponse,
  providerApiKey,
  providerConfig,
  shouldRetryWithFixedLength,
} from './providers';

export interface HandlerDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Wall-clock budget for a single upstream attempt. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

function readOpaqueHeader(request: Request, name: string, code: ErrorCode): string {
  const value = request.headers.get(name);
  if (!value || !isValidOpaqueId(value)) {
    throw new HttpError(400, code, `Header ${name} must be 8-64 URL-safe characters.`);
  }
  return value;
}

function readDeclaredLength(request: Request): number {
  const raw = request.headers.get('content-length');
  if (raw === null) return -1;
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(
      400,
      'content_length_invalid',
      'Content-Length must be a non-negative integer.',
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new HttpError(400, 'content_length_invalid');
  }
  if (value > MAX_AUDIO_BYTES) {
    throw new HttpError(413, 'audio_too_large', `Audio exceeds the ${MAX_AUDIO_BYTES} byte limit.`);
  }
  return value;
}

function isAbortError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderResponseError('Upstream response was not JSON');
  }
}

interface AttemptResult {
  response: Response;
  sentBytes: number;
}

/**
 * Handles one raw-audio chunk. The body is streamed into a generated multipart
 * envelope. If the upstream explicitly requires a known Content-Length (411),
 * the remaining capped bytes are buffered once and the request is retried with
 * a real Content-Length. No other failure triggers an automatic re-send,
 * because a timeout or connection drop has an unknown provider-side outcome.
 */
export async function handleTranscribe(
  request: Request,
  env: Env,
  providerId: 'cohere' | 'groq',
  cors: Record<string, string>,
  requestId: string,
  deps: HandlerDeps = {},
): Promise<Response> {
  const started = (deps.now ?? Date.now)();
  const config = providerConfig(providerId, env);
  const apiKey = providerApiKey(providerId, env);
  if (!config || !apiKey) {
    throw new HttpError(
      503,
      'provider_not_configured',
      `The ${providerId} provider is not configured on this Worker.`,
    );
  }

  const mimeType = normalizeMimeType(request.headers.get('content-type'));
  if (!isAcceptedAudioMime(mimeType)) {
    throw new HttpError(
      415,
      'unsupported_media_type',
      'Content-Type must be one of the accepted audio MIME types.',
    );
  }

  const declaredLength = readDeclaredLength(request);
  readOpaqueHeader(request, REQUEST_HEADERS.jobId, 'invalid_job_id');
  readOpaqueHeader(request, REQUEST_HEADERS.chunkId, 'invalid_chunk_id');
  readOpaqueHeader(request, REQUEST_HEADERS.idempotencyKey, 'invalid_idempotency_key');

  const filename = sanitizeFilename(request.headers.get(REQUEST_HEADERS.audioFilename), mimeType);
  const language = parseLanguage(request.headers.get(REQUEST_HEADERS.language));

  const body = request.body;
  if (!body) throw new HttpError(400, 'empty_body', 'No audio bytes were received.');

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fields = languageField(config, language);

  const [streamBranch, fallbackBranch] = body.tee();
  const counter: ByteCounter = limitBytes(streamBranch, MAX_AUDIO_BYTES);
  let attempts = 0;
  let buffered = false;

  // Reject bodies that carry no audio bytes before any upstream call. The
  // probe stops at the first byte (or end of stream) so long recordings keep
  // streaming through the byte-capped branch untouched.
  const probe = counter.stream.getReader();
  let receivedAudio = false;
  try {
    for (;;) {
      const { done, value } = await probe.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        receivedAudio = true;
        break;
      }
    }
  } catch (error) {
    await probe.cancel().catch(() => undefined);
    if (error instanceof ByteLimitExceededError) {
      throw new HttpError(
        413,
        'audio_too_large',
        `Audio exceeds the ${MAX_AUDIO_BYTES} byte limit.`,
      );
    }
    throw error;
  }
  if (!receivedAudio) {
    await probe.cancel().catch(() => undefined);
    throw new HttpError(400, 'empty_body', 'No audio bytes were received.');
  }
  await probe.releaseLock();

  const runAttempt = async (mode: 'stream' | 'fixed'): Promise<AttemptResult> => {
    attempts += 1;
    const boundary = createBoundary();
    let upstreamBody: ReadableStream<Uint8Array> | Uint8Array;
    let bodyLength: number | null = null;
    let audioBytes = 0;

    if (mode === 'stream') {
      upstreamBody = streamMultipartBody({
        boundary,
        fields,
        file: { filename, contentType: mimeType, data: counter.stream },
      });
    } else {
      buffered = true;
      let bytes: Uint8Array;
      try {
        bytes = await readBoundedBytes(fallbackBranch, MAX_AUDIO_BYTES);
      } catch (error) {
        if (error instanceof ByteLimitExceededError) {
          throw new HttpError(
            413,
            'audio_too_large',
            `Audio exceeds the ${MAX_AUDIO_BYTES} byte limit.`,
          );
        }
        throw error;
      }
      const multipart = buildMultipartBody({
        boundary,
        fields,
        file: { filename, contentType: mimeType, bytes },
      });
      upstreamBody = multipart;
      bodyLength = multipart.byteLength;
      audioBytes = bytes.byteLength;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('upstream timeout')), timeoutMs);
    const signal =
      typeof AbortSignal.any === 'function'
        ? AbortSignal.any([request.signal, controller.signal])
        : controller.signal;

    const headers: Record<string, string> = {
      authorization: `Bearer ${apiKey}`,
      'content-type': multipartContentType(boundary),
      accept: 'application/json',
      'x-client-request-id': requestId,
    };
    if (bodyLength !== null) headers['content-length'] = String(bodyLength);

    try {
      const response = await fetchImpl(config.upstreamUrl, {
        method: 'POST',
        headers,
        body: upstreamBody as BodyInit,
        signal,
        // Node's fetch requires half-duplex for streamed request bodies; the
        // Workers runtime ignores this property.
        ...(mode === 'stream' ? { duplex: 'half' } : {}),
      } as RequestInit);
      const sentBytes = mode === 'stream' ? counter.total() : audioBytes;
      if (counter.exceeded() || sentBytes > MAX_AUDIO_BYTES) {
        throw new HttpError(
          413,
          'audio_too_large',
          `Audio exceeds the ${MAX_AUDIO_BYTES} byte limit.`,
        );
      }
      return { response, sentBytes };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (counter.exceeded()) {
        throw new HttpError(
          413,
          'audio_too_large',
          `Audio exceeds the ${MAX_AUDIO_BYTES} byte limit.`,
        );
      }
      if (isAbortError(error)) {
        throw new HttpError(504, 'provider_timeout', 'The transcription provider timed out.');
      }
      throw new HttpError(
        502,
        'provider_network_error',
        'Could not reach the transcription provider.',
      );
    } finally {
      clearTimeout(timeout);
    }
  };

  let attempt = await runAttempt('stream');
  if (shouldRetryWithFixedLength(attempt.response.status)) {
    await attempt.response.body?.cancel().catch(() => undefined);
    attempt = await runAttempt('fixed');
  }
  const response = attempt.response;
  const sentBytes = attempt.sentBytes;

  if (!response.ok) {
    const mapped = mapUpstreamFailure(response.status, response.headers.get('retry-after'));
    await response.body?.cancel().catch(() => undefined);
    throw new HttpError(mapped.status, mapped.code, undefined, mapped.retryAfterSeconds);
  }

  let parsed;
  try {
    parsed = parseProviderResponse(providerId, await readJson(response));
  } catch (error) {
    if (error instanceof ProviderResponseError) {
      throw new HttpError(
        502,
        'provider_invalid_response',
        'The provider returned an unreadable response.',
      );
    }
    throw error;
  }

  if (!buffered) {
    await fallbackBranch.cancel().catch(() => undefined);
  }

  const payload: TranscribeSuccessResponse = {
    ok: true,
    provider: providerId,
    model: config.model,
    text: parsed.text,
    ...(parsed.segments ? { segments: parsed.segments } : {}),
    ...(parsed.language ? { language: parsed.language } : {}),
    meta: {
      requestBytes: sentBytes > 0 ? sentBytes : declaredLength,
      elapsedMs: (deps.now ?? Date.now)() - started,
      attempts,
      buffered,
    },
    requestId,
  };

  return jsonResponse(payload, 200, cors);
}

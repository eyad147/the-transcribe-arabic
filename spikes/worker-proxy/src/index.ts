/**
 * Phase 0 streaming-proxy spike.
 *
 * Scope: prove the transport. Authentication here is a single dev token; the
 * real HMAC session flow lands in Phase 4. The upstream origin can be overridden
 * only when ALLOW_DEV_UPSTREAM === "1" (local spike / tests). Production config
 * must never set it.
 */
import {
  createBoundary,
  createMultipartEnvelope,
  multipartBytes,
  multipartExactLength,
  type TextField,
} from './multipart';

export interface Env {
  COHERE_API_KEY?: string;
  GROQ_API_KEY?: string;
  DEV_SESSION_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
  ALLOW_DEV_UPSTREAM?: string;
  UPSTREAM_BASE?: string;
}

const MAX_AUDIO_BYTES = 24_000_000;
const MAX_PROVIDER_RESPONSE_BYTES = 64 * 1024;
const UPSTREAM_TIMEOUT_MS = 180_000;

const MIME_EXTENSION: Readonly<Record<string, string>> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

type ProviderId = 'cohere' | 'groq';

interface ProviderConfig {
  readonly upstreamUrl: string;
  readonly upstreamPath: string;
  readonly model: string;
  readonly language: string;
  readonly apiKey: (env: Env) => string | undefined;
  readonly extraFields: readonly TextField[];
}

const PROVIDERS: Readonly<Record<ProviderId, ProviderConfig>> = {
  cohere: {
    upstreamUrl: 'https://api.cohere.com/v2/audio/transcriptions',
    upstreamPath: '/v2/audio/transcriptions',
    model: 'cohere-transcribe-arabic-07-2026',
    language: 'ar',
    apiKey: (env) => env.COHERE_API_KEY,
    extraFields: [],
  },
  groq: {
    upstreamUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
    upstreamPath: '/openai/v1/audio/transcriptions',
    model: 'whisper-large-v3',
    language: 'ar',
    apiKey: (env) => env.GROQ_API_KEY,
    // Spike uses plain JSON. Timestamp formats are a Phase 4 concern.
    extraFields: [{ name: 'response_format', value: 'json' }],
  },
};

interface CorsResult {
  readonly allowed: boolean;
  readonly headers: Record<string, string>;
}

function resolveCors(request: Request, env: Env): CorsResult {
  const origin = request.headers.get('origin');
  if (!origin) return { allowed: true, headers: {} };
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (!allowed.includes(origin)) return { allowed: false, headers: {} };
  return {
    allowed: true,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':
        'authorization, content-type, x-audio-filename, x-job-id, x-chunk-id, x-idempotency-key',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  };
}

function json(
  status: number,
  body: unknown,
  cors: CorsResult,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors.headers, ...extra },
  });
}

function errorResponse(
  status: number,
  code: string,
  cors: CorsResult,
  extra: Record<string, string> = {},
): Response {
  return json(status, { ok: false, error: { code, status } }, cors, extra);
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

function isAuthorized(request: Request, env: Env): boolean {
  const header = request.headers.get('authorization');
  const expected = env.DEV_SESSION_TOKEN;
  if (!header || !expected) return false;
  if (!header.startsWith('Bearer ')) return false;
  return timingSafeEqual(header.slice('Bearer '.length).trim(), expected);
}

function isSafeId(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9._-]{1,128}$/.test(value);
}

function sanitizeFilename(raw: string | null, extension: string): string {
  const fallback = `chunk.${extension}`;
  if (!raw) return fallback;
  const base = raw.split(/[\\/]/).pop() ?? '';
  const withoutExtension = base.replace(/\.[^.]*$/, '');
  const cleaned = withoutExtension
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 80);
  return cleaned.length > 0 ? `${cleaned}.${extension}` : fallback;
}

class PayloadTooLargeError extends Error {}

interface LimitedBody {
  readonly stream: ReadableStream<Uint8Array>;
  readonly byteCount: () => number;
  readonly overflowed: () => boolean;
}

/** Pass bytes through while counting them; error the stream above the cap. */
function limitBody(source: ReadableStream<Uint8Array>, limit: number): LimitedBody {
  let bytes = 0;
  let overflowed = false;
  const stream = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > limit) {
          overflowed = true;
          controller.error(new PayloadTooLargeError());
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return { stream, byteCount: () => bytes, overflowed: () => overflowed };
}

async function readTextLimited(response: Response, limit: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return text;
}

function retryAfterHeader(upstream: Response): Record<string, string> {
  const value = upstream.headers.get('retry-after');
  if (!value || !/^\d{1,6}$/.test(value)) return {};
  return { 'Retry-After': value };
}

export async function handleTranscribe(
  request: Request,
  env: Env,
  provider: ProviderId,
  mode: 'stream' | 'fixed',
): Promise<Response> {
  const cors = resolveCors(request, env);
  if (!cors.allowed) return errorResponse(403, 'origin_not_allowed', cors);
  if (!isAuthorized(request, env)) return errorResponse(401, 'unauthorized', cors);

  const config = PROVIDERS[provider];
  const apiKey = config.apiKey(env);
  if (!apiKey) return errorResponse(500, 'provider_not_configured', cors);

  const contentType =
    (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const extension = MIME_EXTENSION[contentType];
  if (!extension) return errorResponse(415, 'unsupported_media_type', cors);

  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) return errorResponse(400, 'invalid_content_length', cors);
    const value = Number(declaredLength);
    if (!Number.isSafeInteger(value)) return errorResponse(400, 'invalid_content_length', cors);
    if (value > MAX_AUDIO_BYTES) return errorResponse(413, 'audio_too_large', cors);
  }
  if (mode === 'fixed' && declaredLength === null) {
    return errorResponse(411, 'content_length_required', cors);
  }

  if (!request.body) return errorResponse(400, 'missing_body', cors);
  if (!isSafeId(request.headers.get('x-job-id'))) return errorResponse(400, 'invalid_job_id', cors);
  if (!isSafeId(request.headers.get('x-chunk-id'))) return errorResponse(400, 'invalid_chunk_id', cors);
  if (!isSafeId(request.headers.get('x-idempotency-key'))) {
    return errorResponse(400, 'invalid_idempotency_key', cors);
  }

  const filename = sanitizeFilename(request.headers.get('x-audio-filename'), extension);
  const fileSize = declaredLength === null ? 0 : Number(declaredLength);

  const upstreamBase =
    env.ALLOW_DEV_UPSTREAM === '1' && env.UPSTREAM_BASE
      ? new URL(config.upstreamPath, env.UPSTREAM_BASE).toString()
      : config.upstreamUrl;

  const fields: readonly TextField[] = [
    ...config.extraFields,
    { name: 'model', value: config.model },
    { name: 'language', value: config.language },
  ];
  const file = { name: 'file', filename, contentType, size: fileSize };
  const boundary = createBoundary();
  const limited = limitBody(request.body, MAX_AUDIO_BYTES);

  let outgoingBody: ReadableStream<Uint8Array> | Uint8Array;
  let outgoingContentType: string;
  let expectedUpstreamLength: number | null = null;
  let fixedLengthFailure = false;

  if (mode === 'fixed') {
    // The client declared a valid length, so the exact multipart size is known.
    // Assemble the fixed body (head + audio + tail) as one fixed-length value,
    // which makes the runtime set `Content-Length` on the outgoing request.
    expectedUpstreamLength = multipartExactLength(boundary, fields, file);
    const audioChunks: Uint8Array[] = [];
    let audioLength = 0;
    for await (const chunk of limited.stream) {
      audioChunks.push(chunk);
      audioLength += chunk.byteLength;
    }
    const audio = new Uint8Array(audioLength);
    let offset = 0;
    for (const chunk of audioChunks) {
      audio.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (audioLength !== file.size) {
      return errorResponse(400, 'content_length_mismatch', cors);
    }
    outgoingContentType = `multipart/form-data; boundary=${boundary}`;
    outgoingBody = multipartBytes(boundary, fields, file, audio);
  } else {
    const envelope = createMultipartEnvelope({
      boundary,
      fields,
      file,
      fileStream: limited.stream,
    });
    outgoingContentType = envelope.contentType;
    outgoingBody = envelope.body;
  }

  const started = Date.now();
  let upstream: Response;
  try {
    upstream = await fetch(upstreamBase, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': outgoingContentType,
      },
      body: outgoingBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    console.error('PROXY_FETCH_ERROR', error instanceof Error ? error.message : String(error));
    if (limited.overflowed()) return errorResponse(413, 'audio_too_large', cors);
    if (mode === 'fixed' && fixedLengthFailure) {
      return errorResponse(400, 'content_length_mismatch', cors);
    }
    return errorResponse(502, 'provider_network_error', cors, { detail: String(error) });
  }

  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    return errorResponse(502, 'provider_redirect_rejected', cors);
  }
  if (upstream.status === 429) {
    await upstream.body?.cancel();
    return errorResponse(429, 'provider_rate_limited', cors, retryAfterHeader(upstream));
  }
  if (upstream.status === 413) {
    await upstream.body?.cancel();
    return errorResponse(413, 'provider_rejected_size', cors);
  }
  if (upstream.status === 401 || upstream.status === 403) {
    await upstream.body?.cancel();
    return errorResponse(502, 'provider_auth_failed', cors);
  }
  if (upstream.status >= 500) {
    await upstream.body?.cancel();
    return errorResponse(502, 'provider_unavailable', cors, retryAfterHeader(upstream));
  }
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return errorResponse(400, 'provider_bad_request', cors);
  }

  const raw = await readTextLimited(upstream, MAX_PROVIDER_RESPONSE_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const upstreamPayload =
    typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const text =
    typeof upstreamPayload?.text === 'string' ? upstreamPayload.text : null;
  if (text === null) return errorResponse(502, 'provider_invalid_response', cors);

  return json(
    200,
    {
      ok: true,
      provider,
      model: config.model,
      text,
      meta: {
        requestBytes: limited.byteCount(),
        upstreamContentLength: mode === 'fixed' ? expectedUpstreamLength : null,
        elapsedMs: Date.now() - started,
      },
      // Echo the provider payload so transport reports (e.g. the spike mock's
      // `mock.transport` / `mock.multipart`) are observable end to end.
      ...(upstreamPayload ?? {}),
    },
    cors,
  );
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const cors = resolveCors(request, env);

  if (request.method === 'OPTIONS') {
    if (!cors.allowed) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: cors.headers });
  }

  if (url.pathname === '/api/health' && request.method === 'GET') {
    return json(200, { ok: true, service: 'alt-worker-proxy-spike', streaming: true }, cors);
  }

  const match = /^\/api\/transcribe\/(cohere|groq)$/.exec(url.pathname);
  if (match && request.method === 'POST') {
    const provider = match[1] as ProviderId;
    const mode = url.searchParams.get('mode') === 'fixed' ? 'fixed' : 'stream';
    return handleTranscribe(request, env, provider, mode);
  }

  return errorResponse(404, 'not_found', cors);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env);
  },
};

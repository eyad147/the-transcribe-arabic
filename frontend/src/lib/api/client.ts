import {
  REQUEST_HEADERS,
  isApiErrorResponse,
  type AuthSessionSuccessResponse,
  type CapabilitiesResponse,
  type CleanRequest,
  type CleanSuccessResponse,
  type ErrorCode,
  type HealthResponse,
  type LanguageCode,
  type ProviderId,
  type TranscribeSuccessResponse,
} from '@alt/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly options: {
      retryAfterSeconds?: number;
      requestId?: string;
      /** The request left the browser, so the provider may have processed it. */
      possiblyProcessed?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get retryAfterSeconds(): number | undefined {
    return this.options.retryAfterSeconds;
  }

  get possiblyProcessed(): boolean {
    return this.options.possiblyProcessed ?? false;
  }

  get requestId(): string | undefined {
    return this.options.requestId;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  getToken?: () => string | null;
  onUnauthorized?: () => void;
  defaultTimeoutMs?: number;
}

export interface TranscribeInput {
  provider: ProviderId;
  blob: Blob;
  filename: string;
  jobId: string;
  chunkId: string;
  idempotencyKey: string;
  language: LanguageCode;
  signal?: AbortSignal;
}

const TIMEOUTS = {
  session: 15_000,
  capabilities: 15_000,
  transcribe: 10 * 60 * 1000,
  // Clean-up uses gemini-3.8-flash by default, which needs ~100-210s per
  // 500-word section (vs ~3s for gemini-3.5-flash-lite) and occasionally far
  // longer under demand. This MUST exceed the Worker's total upstream budget
  // (900s in worker/src/clean.ts, retries included) with headroom: if the
  // browser aborts first, the Worker loses its client and the call is wasted;
  // if the Worker times out first, the browser gets a clean, retryable 504.
  clean: 20 * 60 * 1000,
} as const;

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export class ApiClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly getToken: () => string | null;
  private readonly onUnauthorized?: () => void;
  private readonly defaultTimeoutMs: number;

  constructor(options: ApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
    this.getToken = options.getToken ?? (() => null);
    this.onUnauthorized = options.onUnauthorized;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    options: { timeoutMs: number; auth: boolean; possiblyProcessedOnError?: boolean },
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (options.auth) {
      const token = this.getToken();
      if (!token) {
        throw new ApiError(401, 'unauthorized', 'Sign in to continue.');
      }
      headers.set('authorization', `Bearer ${token}`);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error('timeout')), options.timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([controller.signal, init.signal])
      : controller.signal;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...init, headers, signal });
    } catch (error) {
      const aborted = (error as { name?: string } | null)?.name === 'AbortError';
      throw new ApiError(
        0,
        aborted ? 'provider_timeout' : 'provider_network_error',
        aborted
          ? 'The request timed out before the server replied.'
          : 'Could not reach the transcription server. Check the API URL and your connection.',
        // Only an interrupted request (timeout/abort) may have reached the
        // provider; a resolved connection failure means nothing was sent.
        { possiblyProcessed: aborted && (options.possiblyProcessedOnError ?? false) },
      );
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      let code: ErrorCode = response.status === 401 ? 'unauthorized' : 'server_error';
      let message = `Request failed with status ${response.status}.`;
      let requestId: string | undefined;
      let retryAfterSeconds: number | undefined;
      try {
        const body = (await response.json()) as unknown;
        if (isApiErrorResponse(body)) {
          code = body.error.code;
          message = body.error.message?.trim() || message;
          requestId = body.error.requestId;
          retryAfterSeconds = body.error.retryAfterSeconds;
        }
      } catch {
        // Non-JSON error bodies are mapped to the status-derived code.
      }
      if (retryAfterSeconds === undefined) {
        const header = response.headers.get('retry-after');
        if (header && /^\d+$/.test(header)) retryAfterSeconds = Number(header);
      }
      if (response.status === 401) this.onUnauthorized?.();
      throw new ApiError(response.status, code, message, {
        requestId,
        retryAfterSeconds,
        // A Worker-side upstream timeout (504) may have reached the provider
        // after the request left the browser; treat it as an unknown outcome
        // instead of silently retrying and risking a duplicate charge.
        possiblyProcessed: (options.possiblyProcessedOnError ?? false) && response.status === 504,
      });
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  health(): Promise<HealthResponse> {
    return this.request<HealthResponse>(
      '/api/health',
      { method: 'GET' },
      {
        timeoutMs: TIMEOUTS.capabilities,
        auth: false,
      },
    );
  }

  async login(password: string): Promise<AuthSessionSuccessResponse> {
    return this.request<AuthSessionSuccessResponse>(
      '/api/auth/session',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      },
      { timeoutMs: TIMEOUTS.session, auth: false },
    );
  }

  capabilities(): Promise<CapabilitiesResponse> {
    return this.request<CapabilitiesResponse>(
      '/api/capabilities',
      { method: 'GET' },
      {
        timeoutMs: TIMEOUTS.capabilities,
        auth: true,
      },
    );
  }

  transcribe(input: TranscribeInput): Promise<TranscribeSuccessResponse> {
    return this.request<TranscribeSuccessResponse>(
      `/api/transcribe/${input.provider}`,
      {
        method: 'POST',
        headers: {
          'content-type': input.blob.type || 'audio/mpeg',
          [REQUEST_HEADERS.jobId]: input.jobId,
          [REQUEST_HEADERS.chunkId]: input.chunkId,
          [REQUEST_HEADERS.idempotencyKey]: input.idempotencyKey,
          [REQUEST_HEADERS.audioFilename]: input.filename,
          [REQUEST_HEADERS.language]: input.language,
        },
        body: input.blob,
        ...(input.signal ? { signal: input.signal } : {}),
      },
      { timeoutMs: TIMEOUTS.transcribe, auth: true, possiblyProcessedOnError: true },
    );
  }

  clean(request: CleanRequest): Promise<CleanSuccessResponse> {
    return this.request<CleanSuccessResponse>(
      '/api/clean',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      },
      { timeoutMs: TIMEOUTS.clean, auth: true, possiblyProcessedOnError: true },
    );
  }
}

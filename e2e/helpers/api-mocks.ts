import type { Page } from '@playwright/test';

export const E2E_TOKEN = 'e2e-session-token';
export const E2E_EXPIRES_AT = Date.now() + 60 * 60 * 1000;

export interface MockedAuthCall {
  password: string;
}

export interface MockedTranscribeCall {
  provider: string;
  jobId: string;
  chunkId: string;
}

export interface MockedCleanCall {
  phase?: string;
  cleanPrompt?: string;
  text?: string;
  outline?: string;
  sectionIndex?: number;
  sectionCount?: number;
}

export interface ApiMockState {
  authCalls: MockedAuthCall[];
  capabilitiesCalls: number;
  transcribeCalls: MockedTranscribeCall[];
  /** Number of /api/clean requests; kept for specs that only count calls. */
  cleanCalls: number;
  /** Parsed /api/clean request bodies, in request order. */
  cleanBodies: MockedCleanCall[];
}

/** Synthetic Arabic transcript text; no real audio or provider output is used. */
export const DEFAULT_MOCK_TRANSCRIBE_TEXT =
  'السلام عليكم في هذه المحاضرة التجريبية حول الموجات الصوتية.';

/**
 * Installs deterministic route mocks for every local API surface the app may
 * call. No real provider, Worker secret, or user credential is involved.
 */
export async function installApiMocks(
  page: Page,
  options: { transcribeText?: string; cleanupConfigured?: boolean } = {},
): Promise<ApiMockState> {
  const state: ApiMockState = {
    authCalls: [],
    capabilitiesCalls: 0,
    transcribeCalls: [],
    cleanCalls: 0,
    cleanBodies: [],
  };
  const text = options.transcribeText ?? DEFAULT_MOCK_TRANSCRIBE_TEXT;

  await page.route('**/api/auth/session', async (route) => {
    let body: { password?: string } = {};
    try {
      body = (await route.request().postDataJSON()) as { password?: string };
    } catch {
      body = {};
    }
    state.authCalls.push({ password: body?.password ?? '' });
    await route.fulfill({
      json: { ok: true, token: E2E_TOKEN, expiresAt: E2E_EXPIRES_AT },
    });
  });

  await page.route('**/api/health', async (route) => {
    await route.fulfill({
      json: {
        ok: true,
        service: 'arabic-lecture-transcriber',
        version: '0.0.0-e2e',
        time: new Date().toISOString(),
      },
    });
  });

  await page.route('**/api/capabilities', async (route) => {
    state.capabilitiesCalls += 1;
    await route.fulfill({
      json: {
        ok: true,
        version: '0.0.0-e2e',
        providers: [
          { id: 'cohere', configured: true, timestamps: false },
          { id: 'groq', configured: true, timestamps: true },
        ],
        cleanup: { configured: options.cleanupConfigured ?? false },
        limits: { maxAudioBytes: 24_000_000, maxCleanTextChars: 4000 },
      },
    });
  });

  await page.route('**/api/transcribe/**', async (route) => {
    const request = route.request();
    const segments = new URL(request.url()).pathname.split('/api/transcribe/')[1] ?? '';
    state.transcribeCalls.push({
      provider: segments.split('/')[0] ?? '',
      jobId: request.headers()['x-job-id'] ?? '',
      chunkId: request.headers()['x-chunk-id'] ?? '',
    });
    await route.fulfill({
      json: {
        ok: true,
        provider: 'cohere',
        model: 'e2e-mock-cohere',
        text,
        meta: { requestBytes: 4096, elapsedMs: 120, attempts: 1, buffered: false },
        requestId: 'req_e2e_mock_1',
      },
    });
  });

  await page.route('**/api/clean', async (route) => {
    state.cleanCalls += 1;
    let request: MockedCleanCall = {};
    try {
      request = (await route.request().postDataJSON()) as MockedCleanCall;
    } catch {
      request = {};
    }
    state.cleanBodies.push(request);
    const responseText =
      request.phase === 'outline'
        ? '## المقدمة\n## الموضوع الأول'
        : request.phase === 'appendices'
          ? '## المسرد\n- **الموجات:** اهتزازات تنتقل في الوسط\n\n## قائمة المراجعة النصية\n- لا توجد اقتباسات — الموضع: عام'
          : text;
    await route.fulfill({
      json: {
        ok: true,
        model: 'e2e-mock-gemini',
        text: responseText,
        meta: {
          inputChars: text.length,
          outputChars: responseText.length,
          elapsedMs: 9,
          truncated: false,
        },
        requestId: 'req_e2e_mock_clean',
      },
    });
  });

  return state;
}

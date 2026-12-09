import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_MOCK_TRANSCRIBE_TEXT, installApiMocks } from './helpers/api-mocks';

const WORKER_URL = 'http://127.0.0.1:8787';

function buildSyntheticWav(seconds = 2, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const sampleBytes = 2;
  const dataSize = seconds * sampleRate * numChannels * sampleBytes;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * sampleBytes, 28);
  buffer.writeUInt16LE(numChannels * sampleBytes, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('input[type="url"]').fill(WORKER_URL);
  await page.locator('input[type="password"]').fill('e2e-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /New recording/i })).toBeVisible();
}

test('clean-up provider_unavailable is rendered as clear guidance, not a raw code', async ({
  page,
}) => {
  const state = await installApiMocks(page);

  await page.route('**/api/capabilities', async (route) => {
    await route.fulfill({
      json: {
        ok: true,
        version: '0.0.0-e2e',
        providers: [
          { id: 'cohere', configured: true, timestamps: false },
          { id: 'groq', configured: true, timestamps: true },
        ],
        cleanup: { configured: true },
        limits: { maxAudioBytes: 24_000_000, maxCleanTextChars: 200_000 },
      },
    });
  });

  await page.route('**/api/clean', async (route) => {
    await route.fulfill({
      status: 503,
      json: {
        ok: false,
        error: {
          code: 'provider_unavailable',
          message: 'provider_unavailable',
          requestId: 'req_clean_unavailable',
        },
      },
    });
  });

  await signIn(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'clean-up-synthetic.wav',
    mimeType: 'audio/wav',
    buffer: buildSyntheticWav(),
  });
  await page.getByRole('button', { name: 'Start transcription' }).click();
  const openTranscript = page.getByRole('button', { name: 'Open transcript' });
  await expect(openTranscript).toBeEnabled({ timeout: 120_000 });
  await openTranscript.click();
  await expect(page.getByText(DEFAULT_MOCK_TRANSCRIBE_TEXT)).toBeVisible();

  await page.getByRole('tab', { name: 'Clean', exact: true }).click();
  await page.getByRole('button', { name: 'Clean with Gemini' }).click();

  await expect(page.getByText(/The clean-up provider is unavailable right now\./)).toBeVisible();
  await expect(page.getByText(/Request id: req_clean_unavailable/)).toBeVisible();
  await expect(page.getByText(/^provider_unavailable$/)).toHaveCount(0);
  expect(state.transcribeCalls.length).toBeGreaterThanOrEqual(1);
});

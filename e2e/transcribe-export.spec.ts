import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { installApiMocks, DEFAULT_MOCK_TRANSCRIBE_TEXT } from './helpers/api-mocks';

const WORKER_URL = 'http://127.0.0.1:8787';

/** Minimal valid PCM mono 16 kHz WAV (silent), small enough for a smoke job. */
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

test.describe('mocked transcription and export', () => {
  test('runs a mocked transcription job to completion and exports TXT and DOCX', async ({
    page,
  }) => {
    const state = await installApiMocks(page, { cleanupConfigured: true });

    await signIn(page);

    // A distinctive synthetic prompt proves the exact Settings text reaches every phase.
    const syntheticPrompt = 'نص تجريبي مميز للاختبار الآلي فقط.';
    await page.getByRole('link', { name: 'Settings' }).click();
    const promptBox = page.getByRole('textbox', { name: /System prompt for AI/ });
    await promptBox.fill(syntheticPrompt);
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText(/Settings saved\./)).toBeVisible();
    await page.getByRole('link', { name: 'Dashboard' }).click();
    await expect(page.getByRole('heading', { name: /New recording/i })).toBeVisible();

    const wav = buildSyntheticWav();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'lecture-01.wav',
      mimeType: 'audio/wav',
      buffer: wav,
    });
    await expect(page.getByText('lecture-01.wav')).toBeVisible();

    await page.getByRole('button', { name: 'Start transcription' }).click();

    const openTranscript = page.getByRole('button', { name: 'Open transcript' });
    await expect(openTranscript).toBeEnabled({ timeout: 120_000 });
    await openTranscript.click();

    await expect(page.getByText('lecture-01.wav')).toBeVisible();
    await expect(page.getByText(DEFAULT_MOCK_TRANSCRIBE_TEXT)).toBeVisible();

    // Clean tab sends the verbatim text through the Settings system prompt.
    await page.getByRole('tab', { name: 'Clean' }).click();
    const sendToAi = page.getByRole('button', { name: 'Send to AI' });
    await expect(sendToAi).toBeVisible();
    await sendToAi.click();
    await expect(page.getByText(/AI transcript saved/)).toBeVisible();

    // Every outline/section/appendices request carries the trimmed Settings prompt verbatim.
    expect(state.cleanCalls).toBe(state.cleanBodies.length);
    expect(state.cleanBodies.length).toBeGreaterThanOrEqual(3);
    expect(new Set(state.cleanBodies.map((body) => body.phase))).toEqual(
      new Set(['outline', 'section', 'appendices']),
    );
    for (const body of state.cleanBodies) {
      expect(body.cleanPrompt).toBe(syntheticPrompt.trim());
    }

    await page.getByRole('tab', { name: 'Verbatim' }).click();

    expect(state.transcribeCalls.length).toBeGreaterThanOrEqual(1);
    expect(state.transcribeCalls[0]?.provider).toBe('cohere');

    const txtDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export TXT' }).click();
    const txtDownload = await txtDownloadPromise;
    const txtPath = await txtDownload.path();
    const txtContent = await readFile(txtPath, 'utf8');
    expect(txtContent).toContain(DEFAULT_MOCK_TRANSCRIBE_TEXT);

    const docxDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export DOCX' }).click();
    const docxDownload = await docxDownloadPromise;
    expect(docxDownload.suggestedFilename()).toMatch(/\.docx$/i);
  });

  test('offers PDF print export without a content download shortcut', async ({ page }) => {
    const state = await installApiMocks(page);
    await signIn(page);

    const wav = buildSyntheticWav();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'lecture-pdf.wav',
      mimeType: 'audio/wav',
      buffer: wav,
    });
    await page.getByRole('button', { name: 'Start transcription' }).click();
    const openTranscript = page.getByRole('button', { name: 'Open transcript' });
    await expect(openTranscript).toBeEnabled({ timeout: 120_000 });
    await openTranscript.click();

    const pdfButton = page.getByRole('button', { name: 'Export PDF' });
    await expect(pdfButton).toBeEnabled();
    await pdfButton.click();
    await expect(
      page.getByText(
        /PDF export failed|Could not create the PDF print view|Could not load the embedded Amiri font/,
      ),
    ).toHaveCount(0);
    // `afterprint` removes the invisible print view holding transcript content.
    const printFrame = page.locator('iframe[aria-hidden="true"][tabindex="-1"]');
    await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>(
        'iframe[aria-hidden="true"][tabindex="-1"]',
      );
      frame?.contentWindow?.dispatchEvent(new Event('afterprint'));
    });
    await expect(printFrame).toHaveCount(0);
    expect(state.transcribeCalls.length).toBeGreaterThanOrEqual(1);
  });
});

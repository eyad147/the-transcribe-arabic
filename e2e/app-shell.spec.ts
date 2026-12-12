import { expect, test, type Page } from '@playwright/test';
import { installApiMocks } from './helpers/api-mocks';

const WORKER_URL = 'http://127.0.0.1:8787';

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('input[type="url"]').fill(WORKER_URL);
  await page.locator('input[type="password"]').fill('e2e-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /New recording/i })).toBeVisible();
}

test.describe('app shell', () => {
  test('renders the login screen for an anonymous visitor without calling the API', async ({
    page,
  }) => {
    const state = await installApiMocks(page);

    await page.goto('/');

    await expect(page.getByRole('heading', { name: /Arabic Lecture Transcriber/i })).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(page.getByLabel('Worker URL')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

    expect(state.authCalls).toEqual([]);
    expect(state.capabilitiesCalls).toBe(0);
  });

  test('seeds the Settings system prompt with the shared default and Reset restores it', async ({
    page,
  }) => {
    await installApiMocks(page);
    await signIn(page);

    await page.getByRole('link', { name: 'Settings' }).click();
    const promptBox = page.getByRole('textbox', { name: /System prompt for AI/ });
    await expect(promptBox).toBeVisible();
    // The default prompt is seeded from shared DEFAULT_AI_SYSTEM_PROMPT; this is its opening.
    await expect(promptBox).toHaveValue(/^أنت محرر متخصص/);

    const syntheticPrompt = 'نص تجريبي لاختبار إعادة الضبط فقط.';
    await promptBox.fill(syntheticPrompt);
    await expect(promptBox).toHaveValue(syntheticPrompt);

    await page.getByRole('button', { name: 'Reset to default system prompt' }).click();
    await expect(promptBox).toHaveValue(/^أنت محرر متخصص/);
    await expect(promptBox).not.toHaveValue(syntheticPrompt);
  });
});

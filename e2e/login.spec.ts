import { expect, test } from '@playwright/test';
import { installApiMocks } from './helpers/api-mocks';

test.describe('login', () => {
  test('signs in with a mocked session and opens the dashboard', async ({ page }) => {
    const state = await installApiMocks(page);

    await page.goto('/');
    await page.locator('input[type="url"]').fill('http://127.0.0.1:8787');
    await page.locator('input[type="password"]').fill('e2e-password');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByRole('heading', { name: /New recording/i })).toBeVisible();
    await expect(page.getByText('Recent jobs')).toBeVisible();

    expect(state.authCalls).toHaveLength(1);
    expect(state.authCalls[0]?.password).toBe('e2e-password');
    expect(state.capabilitiesCalls).toBeGreaterThanOrEqual(1);
  });

  test('shows an error and stays signed out when the mocked session is rejected', async ({
    page,
  }) => {
    await page.route('**/api/auth/session', async (route) => {
      await route.fulfill({
        status: 401,
        json: {
          ok: false,
          error: { code: 'unauthorized', message: 'Invalid password.' },
        },
      });
    });

    await page.goto('/');
    await page.locator('input[type="password"]').fill('wrong-password');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByText('Invalid password.')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Arabic Lecture Transcriber/i })).toBeVisible();
  });
});

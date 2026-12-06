import { expect, test } from '@playwright/test';
import { installApiMocks } from './helpers/api-mocks';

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
});

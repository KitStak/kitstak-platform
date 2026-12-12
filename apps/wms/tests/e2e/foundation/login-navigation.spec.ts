import { expect, test } from '@playwright/test';
import { e2ePassword, ROLE_EMAILS } from '../fixtures/roles';

test.use({ storageState: { cookies: [], origins: [] }, trace: 'off' });

for (const [next, destination] of [
  ['', '/dashboard'],
  ['/dashboard?from=login', '/dashboard?from=login'],
  ['/\\outside.invalid', '/dashboard'],
]) {
  test(`password sign-in loads a fresh authenticated document for ${next || 'the default destination'}`, async ({
    page,
  }) => {
    await page.goto('/login?local=1&next=' + encodeURIComponent(next));
    const target = new URL(destination, page.url()).href;
    const submit = page.locator('form button[type=submit]').first();
    await expect(submit).toBeEnabled();
    await page.locator('#login-email').fill(ROLE_EMAILS.admin);
    await page.locator('#login-password').fill(e2ePassword());
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().isNavigationRequest() && r.url() === target, {
        timeout: 40000,
      }),
      submit.click(),
    ]);
    expect(response.ok()).toBe(true);
    await expect(page).toHaveURL(target);
    await expect(page.locator('#login-password')).toHaveCount(0);
  });
}

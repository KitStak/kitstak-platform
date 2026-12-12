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
    if (!next) {
      // Purchase orders loads fields alongside the grid. A transient rejection must not
      // send the dashboard session back to login, even when the first check also fails.
      const denied = {
        status: 401,
        json: { success: false, code: 'UNAUTHENTICATED', error: 'Authentication required' },
      };
      let checks = 0;
      await page.route(
        '**/api/custom-fields**',
        async (route) => {
          await page.route('**/api/me', async (probe) => {
            checks++;
            if (checks === 1) await probe.fulfill(denied);
            else await probe.continue();
          });
          await route.fulfill(denied);
        },
        { times: 1 },
      );
      const recovered = page.waitForResponse(
        (r) => checks >= 2 && new URL(r.url()).pathname === '/api/me' && r.ok(),
      );
      await page.goto('/receiving');
      await recovered;
      await expect(page.getByRole('heading', { name: 'Purchase orders', exact: true }).first()).toBeVisible();
      await expect(page).toHaveURL(/\/receiving(\?|$)/);
    }
  });
}

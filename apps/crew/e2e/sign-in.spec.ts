/**
 * SPEC 13 flow 1: sign in through the form and land on Home, on the small crew-only workspace
 * (`pnpm db:seed --org=crew-only`). The locked screen half needs a server that checks plans
 * (ENTITLEMENTS_DEV_ALLOW_ALL=0) and a login whose workspace has no Crew: set E2E_LOCKED_EMAIL to run it.
 */
import { expect, test } from './support/test';
import { seedPassword } from './support/env';

const CREW_ONLY_OWNER = 'owner@crew-only.example';

async function signInWithForm(page: import('./support/test').Page, email: string): Promise<void> {
  await page.goto('/login?local=1');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(seedPassword());
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('sign in: the form opens Home for a crew-only workspace', async ({ page }, testInfo) => {
  await signInWithForm(page, CREW_ONLY_OWNER);
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByTestId('home-site').first()).toBeVisible();
  await expect(page.getByTestId('plan-lock')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('home.png'), fullPage: true });
});

test('sign in: a workspace without Crew sees the locked screen', async ({ page }, testInfo) => {
  const locked = process.env.E2E_LOCKED_EMAIL;
  test.skip(!locked, 'Set E2E_LOCKED_EMAIL and run the server with ENTITLEMENTS_DEV_ALLOW_ALL=0.');
  await signInWithForm(page, locked!);
  await expect(page.getByTestId('plan-lock')).toBeVisible();
  await expect(page.getByTestId('plan-lock-secondary')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('locked.png'), fullPage: true });
});

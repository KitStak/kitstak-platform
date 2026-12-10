/**
 * SPEC 13 flow 9: a lead (ops.manager@, role lead) signs in and walks the pages a lead can open. No page shows
 * a dollar amount or a pay label, since pay and cost are kept from leads. Read only.
 */
import { expect, test } from './support/test';
import { seedPassword } from './support/env';

const LEAD_EMAIL = 'ops.manager@kitstak.io';
const PAGES = ['/', '/schedule', '/people', '/time', '/time-off', '/skills'];
const PRIVATE = /\$\s?\d|Pay rate|Hourly rate|Wage|Labor cost|Payroll id/i;

test('lead: no money and no pay labels on any page', async ({ page }, testInfo) => {
  await page.goto('/login?local=1');
  await page.getByLabel('Work email').fill(LEAD_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(seedPassword());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);

  for (const path of PAGES) {
    const response = await page.goto(path);
    if (!response || response.status() >= 400) continue;
    await page.waitForLoadState('networkidle');
    const text = await page.locator('body').innerText();
    const found = PRIVATE.exec(text);
    expect(found?.[0] ?? null, `${path} shows "${found?.[0]}" to a lead`).toBeNull();
    await page.screenshot({
      path: testInfo.outputPath(`lead${path.replace(/\//g, '-') || '-home'}.png`),
      fullPage: true,
    });
  }
});

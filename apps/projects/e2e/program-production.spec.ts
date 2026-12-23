import { expect, test } from '@playwright/test';

// Run against the local Northwind CRM and Projects demo seeds.
test('program production follows the app theme and prints only the meeting report', async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) {
    test.skip(true, 'Requires the local Northwind demo');
    return;
  }
  const login = await page.request.post('/api/auth/sign-in/email', {
    data: { email: 'maya@northwind-robotics.example', password: 'Northwind-Demo-2026!' },
    headers: { origin: new URL(baseURL).origin },
  });
  expect(login.status()).toBe(200);
  await page.setViewportSize({ width: 1915, height: 910 });
  await page.goto('/programs/DUDE');
  await expect(page.getByTestId('program-overview')).toBeVisible({ timeout: 60000 });
  const tab = page.getByTestId('program-tab-production');
  await tab.click();
  await expect(tab).toHaveAttribute('aria-current', 'page', { timeout: 60000 });
  const report = page.locator('[data-production-report]');
  await expect(report.getByRole('progressbar', { name: 'Cumulative production progress' })).toBeVisible();
  await expect(report.locator('button time')).toHaveCount(14);
  const initial = await page.locator('html').getAttribute('data-theme');
  for (const theme of ['light', 'dark']) {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme)
      await page.getByRole('button', { name: 'Toggle light/dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const fill = report.getByRole('progressbar', { name: 'Cumulative production progress' }).locator('span');
    const expected = await report.evaluate((el) => getComputedStyle(el).getPropertyValue('--chart-1').trim());
    expect(expected).toMatch(/^#[a-f0-9]{6}$/i);
    const rgb = expected
      .slice(1)
      .match(/../g)!
      .map((pair) => parseInt(pair, 16));
    await expect(fill).toHaveCSS('background-color', 'rgb(' + rgb.join(', ') + ')');
    await page.screenshot({
      path: testInfo.outputPath('production-' + theme + '.png'),
      animations: 'disabled',
    });
  }
  if (initial === 'light') await page.getByRole('button', { name: 'Toggle light/dark theme' }).click();
  const monthly = page.getByTestId('program-kpi-month').filter({ visible: true });
  await expect(monthly).toHaveCount(1);
  await report.getByRole('button', { name: 'Present', exact: true }).click();
  const meeting = page.getByRole('dialog', { name: 'Production presentation' });
  await expect(meeting).toBeVisible();
  await expect(meeting).not.toContainText(/\$|price card|revenue|billing|invoice/i);
  await page.screenshot({ path: testInfo.outputPath('meeting.png'), animations: 'disabled' });
  await page.emulateMedia({ media: 'print' });
  await expect(monthly).toHaveCount(0);
  await expect(page.getByTestId('program-tabs')).toBeHidden();
  await expect(report.getByRole('heading', { name: 'Next 14 days', exact: true })).toBeVisible();
  await page.pdf({ path: testInfo.outputPath('production.pdf'), format: 'Letter' });
  await page.emulateMedia({ media: 'screen' });
  await page.keyboard.press('Escape');
  await expect(meeting).toBeHidden();
  await expect(tab).toBeVisible();
});

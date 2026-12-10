/**
 * Phase 6 in the browser (docs/crew/SPEC.md 4.10, 6.1 `/skills`, SPEC 13 item 3, the certification warning), at
 * 1440 and 390 wide, light and dark, as the MLT1 supervisor (j.okafor@) on the seeded `kitstak` org:
 *   - Skills opens on the matrix; Ending soon lists the seeded expired Forklift card (S-3001) and the cards that end
 *     within 30 days; a matrix cell opens the card dialog with the end worked out in words.
 *   - What jobs need shows Receiving needs a Forklift card.
 *   - The schedule of next week shows the Receiving shift needs a Forklift card, and the expired card holder's
 *     chip carries the warning in words ("It has expired").
 *   - The person Skills tab lists the cards with their status.
 * Read only: nothing is saved, so the seed story stays as it is.
 */
import { expect, test } from './support/test';
import { SUPERVISOR_AUTH_STATE } from './support/env';

test.use({ storageState: SUPERVISOR_AUTH_STATE, timezoneId: 'America/New_York', locale: 'en-US' });

const nextWeekStart = (): string => {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const sunday = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + 7));
  return sunday.toISOString().slice(0, 10);
};

test('skills: matrix, ending soon, what jobs need and the schedule warning', async ({ page }, testInfo) => {
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
  const phone = (testInfo.project.use.viewport?.width ?? 1440) < 768;

  await page.goto('/skills');
  await expect(page.getByTestId('skills-page')).toBeVisible();
  await expect(page.getByTestId('skills-matrix')).toBeVisible();
  expect(await page.getByTestId('matrix-row').count()).toBeGreaterThan(5);
  // No sideways scroll on the page itself: the matrix scrolls inside its panel.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1);
  await shot('matrix');

  await page.getByRole('tab', { name: /Ending soon/ }).click();
  const expired = page.getByTestId('ending-row').filter({ hasText: 'S-3001' });
  await expect(expired).toBeVisible();
  await expect(expired).toContainText('Forklift');
  await expect(expired).toContainText(/Expired/);
  await expect(
    page
      .getByTestId('ending-row')
      .filter({ hasText: /Ending soon/ })
      .first(),
  ).toBeVisible();
  await shot('ending');

  await expired.getByTestId('renew-card').click();
  const dialog = page.getByTestId('cert-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('cert-preview')).toContainText(/Ends/);
  await shot('renew-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.getByRole('tab', { name: /What jobs need/ }).click();
  const receiving = page.getByTestId('need-target').filter({ hasText: 'Receiving' }).first();
  await expect(receiving).toContainText('Forklift card');
  await shot('needs');

  await page.goto(`/schedule?week=${nextWeekStart()}`);
  if (!phone) {
    await expect(
      page.getByTestId('shift-needs').filter({ hasText: 'Needs Forklift card' }).first(),
    ).toBeVisible();
    await expect(
      page.getByTestId('chip-warning').filter({ hasText: 'It has expired' }).first(),
    ).toBeAttached();
  }
  await shot('schedule');

  await page.goto('/skills?tab=ending');
  await page.getByTestId('ending-row').filter({ hasText: 'S-3001' }).getByRole('link').first().click();
  await expect(page.getByTestId('person-skills')).toBeVisible();
  await expect(page.getByTestId('person-cert').first()).toContainText('Forklift');
  await shot('person-skills');
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('skills: add a Forklift card with a photo from the matrix, open the copy, then remove the card', async ({
  page,
}) => {
  // The clock test person 9901 (made by global setup, removed by teardown) starts with no cards.
  await page.goto('/skills');
  const row = page.getByTestId('matrix-row').filter({ hasText: '9901' });
  await expect(row).toBeVisible();
  await row.getByTestId('cert-cell').first().click();
  const dialog = page.getByTestId('cert-dialog');
  await expect(dialog).toBeVisible();
  await dialog
    .getByTestId('card-file')
    .setInputFiles({ name: 'forklift.png', mimeType: 'image/png', buffer: PNG });
  await dialog.getByTestId('cert-save').click();
  await expect(dialog).toBeHidden();
  await expect(row.getByTestId('cert-cell').first()).toContainText(/\w{3} \d+/);
  await row.getByRole('link').first().click();
  const card = page.getByTestId('person-cert').filter({ hasText: 'Forklift' });
  await expect(card).toContainText('Good');
  const href = await card.getByTestId('card-link').getAttribute('href');
  expect(href).toMatch(/^\/api\/v1\/files\//);
  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('image/png');
  await card.getByRole('button', { name: /Change the Forklift card/ }).click();
  await page.getByTestId('cert-dialog').getByRole('button', { name: 'Remove card' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove card' }).click();
  await expect(page.getByTestId('person-certs-empty')).toBeVisible();
});

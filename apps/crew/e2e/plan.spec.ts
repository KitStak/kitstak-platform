/**
 * Flow 11 (docs/crew/SPEC.md 13): the labor plan shows the seeded Tuesday as 3 people short, and "Fill the gap"
 * opens the schedule with 3 open spots ready. At 1440 and 390 wide, light and dark, on the seeded `kitstak` org:
 *   - as payroll (finance@, every site, sees pay): KS2 Tuesday next week reads 85.00 hours, 11 needed, 8 in the
 *     draft, 3 people short, $468.00 of temps; the inventory count is listed "Add a target pace" and left out;
 *     Fill the gap opens the KS2 schedule on that week with the Fill the gap dialog set to 3 open spots on First,
 *     and the Labor plan row under the grid says 3 short. The dialog is closed without saving, so the story stays.
 *   - as the MLT1 supervisor (j.okafor@, no pay): the plan shows no temp cost and no dollar amount anywhere.
 */
import { expect, test } from './support/test';
import { PAYROLL_AUTH_STATE, SUPERVISOR_AUTH_STATE } from './support/env';

test.use({ timezoneId: 'America/New_York', locale: 'en-US' });

/** Tuesday of next week (sites start the week on Sunday). */
const storyDay = (): string => {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const tuesday = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + 9));
  return tuesday.toISOString().slice(0, 10);
};

test.describe('labor plan as payroll', () => {
  test.use({ storageState: PAYROLL_AUTH_STATE });

  test('the seeded Tuesday is 3 people short and Fill the gap opens the schedule with 3 open spots', async ({
    page,
  }, testInfo) => {
    const shot = (name: string) =>
      page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
    const phone = (testInfo.project.use.viewport?.width ?? 1440) < 768;
    const day = storyDay();

    await page.goto('/plan');
    await expect(page.getByTestId('plan-view')).toBeVisible();
    await page.getByTestId('plan-site').click();
    await page.getByRole('option', { name: /KS2/ }).click();
    await expect(page).toHaveURL(/site=/);
    const card = page.locator(`[data-testid="plan-day"][data-date="${day}"]`);
    await expect(card).toHaveAttribute('data-state', 'short');
    await expect(card.getByTestId('plan-day-gap')).toHaveText('3 people short');
    await expect(card).toContainText('11 needed');
    await expect(card).toContainText('8 in the draft');
    await expect(card.getByTestId('plan-day-cost')).toHaveText('Temps about $468.00');
    await card.click();

    const detail = page.getByTestId('plan-day-detail');
    await expect(detail.getByTestId('plan-stat-hours-needed')).toHaveText('85.00');
    await expect(detail.getByTestId('plan-stat-people-needed')).toHaveText('11');
    await expect(detail.getByTestId('plan-stat-in-the-draft')).toHaveText('8');
    await expect(detail.getByTestId('plan-stat-temp-cost')).toHaveText('$468.00');
    await expect(detail.getByTestId('plan-explain')).toContainText(
      '85.00 divided by 8.00 hours a shift is 10.625, so 11 people.',
    );
    await expect(detail.getByTestId('plan-missing-pace')).toBeVisible();
    await expect(detail.locator('a:visible', { hasText: 'Add a target pace' }).first()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(1);
    await shot('plan-story-day');

    await page.getByTestId('plan-fill-gap').click();
    await expect(page).toHaveURL(/\/schedule\?/);
    const dialog = page.getByRole('dialog', { name: 'Fill the gap' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('fill-slots')).toHaveValue('3');
    await expect(dialog.getByTestId('fill-template')).toContainText('First');
    await expect(dialog).toContainText('goes from 8 to 11 people, with 3 open');
    await expect(dialog.getByTestId('fill-save')).toHaveText('Add 3 open spots');
    await expect(dialog.getByTestId('fill-save-people')).toHaveText('Add and fill with free people');
    await shot('fill-the-gap');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/fill=/);

    if (phone) await expect(page.getByTestId('day-plan').filter({ hasText: '3 short' })).toBeVisible();
    else
      await expect(
        page.locator(`[data-testid="plan-gap"][data-date="${day}"]`).getByTestId('plan-gap-words'),
      ).toHaveText('3 short');
  });
});

test.describe('labor plan as a supervisor with no pay', () => {
  test.use({ storageState: SUPERVISOR_AUTH_STATE });

  test('shows no temp cost and no dollar amount', async ({ page }, testInfo) => {
    await page.goto('/plan');
    await expect(page.getByTestId('plan-view')).toBeVisible();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    await expect(page.getByTestId('plan-day-cost')).toHaveCount(0);
    await expect(page.getByTestId('plan-temp-rate')).toHaveCount(0);
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(/\$\s?\d/);
    await page.screenshot({ path: testInfo.outputPath('plan-supervisor.png'), fullPage: true });
  });
});

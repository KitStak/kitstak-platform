/**
 * SPEC 13 Playwright item 8, at 1440 and 390 wide, light and dark. As payroll, on /time/export: pick the
 * approved KS2 week (seeded: approved and sent once), preview and download it by week and by day, read
 * both CSV files and check that their total_hours add up to the timesheet total to the cent of an hour.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './support/test';
import { PAYROLL_AUTH_STATE } from './support/env';
import { dateText } from './support/contexts';
import { hundredths, lastWeekAt, parseCsv, type SiteWeek } from './support/weeks';

test.use({ storageState: PAYROLL_AUTH_STATE });

let week: SiteWeek;

test.beforeAll(async () => {
  week = await lastWeekAt('KS2');
});

/** The timesheet total of the week, from the table on a wide screen or the card list on a phone. */
async function timesheetTotal(page: Page): Promise<{ readonly total: number; readonly people: number }> {
  await page.goto(`/time?site=${week.siteId}&week=${week.weekStart}`);
  await expect(page.getByTestId('time-status')).toHaveAttribute('data-state', 'approved');
  const table = page.getByTestId('sheet-total');
  if (await table.isVisible()) {
    const people = Number(
      /\d+/.exec((await page.getByTestId('sheet-totals').locator('th').textContent()) ?? '')?.[0] ?? 0,
    );
    return { total: hundredths((await table.textContent()) ?? ''), people };
  }
  const cards = (await page.getByTestId('sheet-cards-total').textContent()) ?? '';
  const match = /^(\d+) (?:person|people): ([\d.]+) hours/.exec(cards.trim());
  if (!match) throw new Error(`No total on the phone cards: "${cards}"`);
  return { total: hundredths(match[2]!), people: Number(match[1]) };
}

/** Preview, then download, in one layout; returns the preview total and the parsed file. */
async function exportAs(page: Page, layout: 'generic_week' | 'generic_day') {
  await page.getByTestId(`export-layout-${layout}`).check();
  await page.getByTestId('export-preview').click();
  const previewTotal = page.getByTestId('export-preview-total');
  await expect(previewTotal).toBeVisible();
  await expect(page.getByTestId('export-preview-table')).toBeVisible();
  const preview = hundredths((await previewTotal.textContent()) ?? '');
  const downloading = page.waitForEvent('download');
  await page.getByTestId('export-download').click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const file = await download.path();
  const csv = parseCsv(await readFile(file, 'utf8'));
  await expect(page.getByText('File ready').last()).toBeVisible();
  return { preview, csv };
}

test('export the approved week by week and by day; both files add up to the timesheet', async ({ page }) => {
  const sheet = await timesheetTotal(page);
  expect(sheet.total).toBeGreaterThan(0);

  await page.goto('/time/export');
  await expect(page.getByTestId('payroll-export')).toBeVisible();
  const section = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: `Week of ${dateText(week.weekStart)}` }) });
  const line = section.getByTestId('export-week').filter({ hasText: week.siteName });
  // Already sent once by the seed, so it is not picked for you: pick it, and only it.
  await expect(line).toContainText(/Exported|Changed after export/);
  const check = line.getByTestId('export-week-check');
  const checkId = await check.getAttribute('id');
  for (const other of await page.getByTestId('export-week-check').all()) {
    if ((await other.getAttribute('id')) !== checkId && (await other.isChecked())) await other.click();
  }
  if (!(await check.isChecked())) await check.click();
  await expect(check).toBeChecked();
  await expect(page.getByText('1 week picked.')).toBeVisible();

  // By week: one row per person, week and labor class.
  const byWeek = await exportAs(page, 'generic_week');
  await expect(page.getByTestId('export-warnings')).toContainText(/sent to payroll|exported/i);
  expect(byWeek.preview).toBe(sheet.total);
  expect(byWeek.csv.header).toEqual(
    expect.arrayContaining([
      'employee_number',
      'first_name',
      'last_name',
      'site_code',
      'week_start',
      'week_end',
      'regular_hours',
      'overtime_hours',
      'double_time_hours',
      'total_hours',
      'approved_by',
      'approved_at',
    ]),
  );
  expect(byWeek.csv.header).not.toEqual(expect.arrayContaining(['work_date']));
  expect(byWeek.csv.rows.length).toBeGreaterThanOrEqual(sheet.people);
  expect(byWeek.csv.rows.every((row) => row.site_code === 'KS2' && row.week_start === week.weekStart)).toBe(
    true,
  );
  const weekSum = byWeek.csv.rows.reduce((sum, row) => sum + hundredths(row.total_hours!), 0);
  expect(weekSum).toBe(sheet.total);
  for (const row of byWeek.csv.rows) {
    expect(
      hundredths(row.regular_hours!) + hundredths(row.overtime_hours!) + hundredths(row.double_time_hours!),
    ).toBe(hundredths(row.total_hours!));
  }

  // By day: the same plus the day, first in, last out and the unpaid break.
  const byDay = await exportAs(page, 'generic_day');
  expect(byDay.preview).toBe(sheet.total);
  expect(byDay.csv.header).toEqual(
    expect.arrayContaining(['work_date', 'first_in', 'last_out', 'unpaid_break_hours', 'total_hours']),
  );
  expect(byDay.csv.rows.length).toBeGreaterThan(byWeek.csv.rows.length);
  const daySum = byDay.csv.rows.reduce((sum, row) => sum + hundredths(row.total_hours!), 0);
  expect(daySum).toBe(sheet.total);
  expect(
    byDay.csv.rows.every(
      (row) => row.work_date! >= week.weekStart && row.work_date! <= byWeek.csv.rows[0]!.week_end!,
    ),
  ).toBe(true);

  // Both files are in the export log, ready to download again.
  await page.reload();
  await expect(page.getByTestId('export-past').locator('li').first()).toContainText(
    `KS2 ${dateText(week.weekStart)}`,
  );
});

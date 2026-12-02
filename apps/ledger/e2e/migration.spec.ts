/**
 * Phase 10 browser flow 11, docs/ledger/SPEC.md 14: moving from QuickBooks. On the `ledger-only`
 * workspace with fresh books (seed steps 1 and 2 only), the owner picks the opening date, brings in
 * the trial balance, then the open invoices and bills from QuickBooks export files; a total that is
 * off by 50 cents is refused, the right one passes the Money owed to you and Bills to pay checks;
 * then the opening is finished and closes for good.
 */
import { execSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { one } from './support/db';
import { databaseUrl, LEDGER_DIR } from './support/env';
import { expectNoPageScroll, resetShots, shot, signedIn } from './support/flow';

const SLUG = 'ledger-only';
const ORG = `(select id from core.organization where slug = '${SLUG}')`;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** The last day of the month four months back, in UTC: the opening date. */
function openingDate(): { iso: string; monthsBack: number; name: RegExp } {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 0));
  const iso = end.toISOString().slice(0, 10);
  const day = end.getUTCDate();
  return {
    iso,
    monthsBack: 4,
    name: new RegExp(`${MONTHS[end.getUTCMonth()]} ${day}(st|nd|rd|th)?, ${end.getUTCFullYear()}`),
  };
}

function freshBooks(): void {
  const url = databaseUrl();
  // A fixed command (the slug is a constant), so a shell string is safe and works with pnpm.cmd on Windows.
  execSync(`pnpm db:seed ${SLUG} --fresh`, {
    cwd: LEDGER_DIR,
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
    timeout: 180_000,
  });
}

/** Opens the import for a stream, types the old books' total when asked, picks the file and checks it. */
async function checkFile(
  page: Page,
  stream: string,
  name: string,
  csv: string,
  total?: string,
): Promise<void> {
  await page.goto(`/import/new?stream=${stream}`);
  await expect(page.getByTestId('import-upload')).toBeVisible();
  if (total !== undefined) await page.getByTestId('import-total').fill(total);
  await page
    .getByTestId('import-file')
    .setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByTestId('import-check').click();
  await expect(page.getByTestId('import-commit')).toBeVisible();
}

async function commitFile(page: Page): Promise<void> {
  await page.getByTestId('import-commit-button').click();
  await expect(page.getByText('Import done')).toBeVisible();
}

test.beforeEach(() => {
  resetShots();
  freshBooks();
});

test('flow 11: opening date, trial balance, open invoices and bills from QuickBooks files; the AR and AP checks pass; finish', async ({
  browser,
}, info) => {
  const context = await signedIn(browser, info, 'owner@ledger-only.example');
  const page = await context.newPage();
  const opening = openingDate();
  const month = opening.iso.slice(0, 7);
  try {
    // 1. The welcome page points at the move.
    await page.goto('/welcome');
    await expect(page.getByTestId('welcome-move')).toBeVisible();
    await expect(
      page.getByTestId('welcome-move').getByRole('link', { name: 'Move my books' }),
    ).toHaveAttribute('href', '/import/opening');
    await page.goto('/import/opening');
    await expect(page.getByTestId('opening-steps')).toBeVisible();
    await expect(page.getByTestId('opening-finish')).toHaveCount(0);
    await shot(page, info, 'migration-start');
    await expectNoPageScroll(page);

    // 2. The opening date, picked on the calendar.
    const form = page.getByTestId('opening-date-form');
    await form.getByRole('button').first().click();
    for (let back = 0; back < opening.monthsBack; back += 1)
      await page.getByRole('button', { name: /previous month/i }).click();
    await page.getByRole('button', { name: opening.name }).click();
    await page.getByTestId('opening-date-save').click();
    await expect(page.getByText('Opening date saved')).toBeVisible();
    expect(
      (await one<{ d: string }>(`select opening_date::text as d from ledger.settings where org_id = ${ORG}`))
        .d,
    ).toBe(opening.iso);

    // 3. The trial balance (QuickBooks: Reports, Trial Balance, Export to CSV).
    await checkFile(
      page,
      'opening_balances',
      'Trial Balance.csv',
      [
        'Account,Debit,Credit,As of',
        `1000 Checking,8250.00,,${opening.iso}`,
        `1500 Equipment,12000.00,,${opening.iso}`,
        `3000 Owner's equity,,20250.00,${opening.iso}`,
      ].join('\n'),
    );
    await commitFile(page);

    // 4. Open invoices: 50 cents over is refused, the right total comes in.
    const ar = [
      'Num,Customer,Date,Due,Amount,Open balance',
      `3101,JNP,${month}-03,${month}-18,1800.00,1800.00`,
      `3102,Orchard Lane Foods,${month}-12,${opening.iso},940.25,615.25`,
    ].join('\n');
    await checkFile(page, 'open_invoices', 'AR Aging Detail.csv', ar, '2414.75');
    await expect(page.getByText(/\$0\.50 over/).first()).toBeVisible();
    await expect(page.getByTestId('import-commit-button')).toBeDisabled();
    await checkFile(page, 'open_invoices', 'AR Aging Detail.csv', ar, '2415.25');
    await shot(page, info, 'migration-open-invoices');
    await commitFile(page);

    // 5. Open bills.
    const ap = [
      'Vendor,Num,Date,Due,Amount,Open balance',
      `Ridgeway Packaging,RP-88,${month}-20,${opening.iso},610.40,610.40`,
      `City Power and Light,CPL-1130,${month}-25,${opening.iso},287.90,287.90`,
    ].join('\n');
    await checkFile(page, 'open_bills', 'Unpaid Bills.csv', ap, '898.30');
    await commitFile(page);

    // 6. The AR and AP checks: the opening page and the books agree with the old totals to the cent.
    await page.goto('/import/opening');
    await expect(page.getByTestId('opening-step-balances')).toHaveAttribute('data-done', 'true');
    await expect(page.getByTestId('opening-step-invoices')).toContainText('2 invoices, $2,415.25 still owed');
    await expect(page.getByTestId('opening-step-bills')).toContainText('2 bills, $898.30 to pay');
    const books = await one<{ ar: string; ap: string; gap: string }>(
      `select coalesce(sum(l.debit_cents - l.credit_cents) filter (where a.system_key = 'ar'), 0)::text as ar,
              coalesce(sum(l.credit_cents - l.debit_cents) filter (where a.system_key = 'ap'), 0)::text as ap,
              coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as gap
         from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id
        where l.org_id = ${ORG} and l.entry_date <= '${opening.iso}'::date`,
    );
    expect(books).toEqual({ ar: '241525', ap: '89830', gap: '0' });

    // 7. Finish: Before Ledger closes for good.
    await page.getByTestId('opening-finish').click();
    await page.getByRole('button', { name: 'Finish and close for good' }).click();
    await expect(page.getByTestId('opening-finished')).toBeVisible();
    await shot(page, info, 'migration-finished');
    const period = await one<{ status: string; before_ledger: boolean }>(
      `select status, before_ledger from ledger.periods where org_id = ${ORG} and period_month = '${month}-01'::date`,
    );
    expect(period).toEqual({ status: 'closed', before_ledger: true });
  } finally {
    await context.close();
  }
});

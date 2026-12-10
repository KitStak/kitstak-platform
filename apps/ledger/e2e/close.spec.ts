/**
 * Phase 7 (month end close) browser flow, docs/ledger/SPEC.md 14 flow 10, as far as Phase 7 goes:
 *   last month is blocked by the unmatched bank lines (and the seed's draft bills and the expense
 *   waiting); a closed month shows its lock, its saved figures and its close pack; editing an
 *   invoice in it is refused; the owner reopens it with a reason; then closes it again from the
 *   checklist: warnings ticked, tasks ticked, the accrual reviewed (the Apex example), Close.
 * Pulse's month lock joins this flow with the Pulse bridge (Phase 9).
 * The seed closes every month before last month and leaves last month open (seed/close.ts).
 */
import { expect, test, type Locator, type Page } from './support/test';
import { one, resetToSeed } from './support/db';
import { expectNoPageScroll, resetShots, shot, signedIn } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;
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
const label = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

async function tickAll(page: Page, boxes: () => Locator) {
  const open = () => boxes().and(page.locator('[data-state="unchecked"]:not([disabled])'));
  for (let left = await open().count(); left > 0; left -= 1) {
    await open().first().click();
    await expect(open()).toHaveCount(left - 1);
  }
}

/** "$161,982.78" as whole cents. */
function cents(text: string): number {
  return Math.round(Number(text.replace(/[^0-9.]/g, '') || '0') * 100);
}

/** Whole cents as the screen shows them: "$3,500.00". */
function dollars(value: number): string {
  return `$${(value / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 10: last month is blocked by unmatched lines; a closed month is locked; reopen with a reason; close it again', async ({
  browser,
}, info) => {
  const context = await signedIn(browser, info, 'admin@kitstak.io');
  const page = await context.newPage();
  try {
    const months = await one<{ last: string; closed: string }>(
      `select to_char(max(period_month) filter (where status = 'closed'), 'YYYY-MM') as closed,
              to_char(date_trunc('month', now() at time zone 'UTC') - interval '1 month', 'YYYY-MM') as last
         from ledger.periods where org_id = ${ORG}`,
    );
    const last = months.last;
    const closed = months.closed;

    // 1. Close: last month is next; the earlier months are closed with a lock.
    await page.goto('/close');
    await expect(page.getByTestId('close-next')).toContainText(label(last));
    await expect(page.locator(`[data-testid="close-month-row"][data-month="${closed}"]`)).toHaveAttribute(
      'data-state',
      'closed',
    );
    await shot(page, info, 'close-overview');
    await expectNoPageScroll(page);

    // 2. Last month: the bank step must clear first (the 3 planned lines), and Close waits.
    await page.getByTestId('open-next-close').click();
    await expect(page.getByRole('heading', { level: 1, name: `Close ${label(last)}` })).toBeVisible();
    const bank = page.locator('[data-testid="close-step"][data-step="bank_matched"]');
    await expect(bank).toHaveAttribute('data-status', 'blocked');
    await expect(bank).toContainText('wait for a match');
    await expect(bank.getByRole('link', { name: 'Open Bank' })).toBeVisible();
    await expect(page.getByTestId('close-month')).toBeDisabled();
    await shot(page, info, 'last-month-blocked');
    await expectNoPageScroll(page);

    // 3. The closed month: its lock, its saved figures, its close pack.
    await page.goto(`/close/${closed}`);
    await expect(page.getByTestId('closed-banner')).toContainText('Closed');
    await expect(page.getByTestId('snapshot-pl')).toContainText('Net profit');
    await shot(page, info, 'closed-month');
    await page.getByRole('link', { name: 'Close pack' }).click();
    await expect(page.getByTestId('close-pack-matches')).toContainText('still match');
    await shot(page, info, 'close-pack');
    await expectNoPageScroll(page);

    // 4. An invoice dated in the closed month cannot be edited or voided.
    const invoice = await one<{ number: string }>(
      `select number from ledger.invoices where org_id = ${ORG} and kind = 'invoice' and status in ('sent', 'partially_paid', 'open') and to_char(issue_date, 'YYYY-MM') = '${closed}' order by number limit 1`,
    );
    await page.goto(`/invoices/${invoice.number}`);
    await expect(page.getByText('is in a closed month')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Void/ })).toHaveCount(0);
    await shot(page, info, 'invoice-in-closed-month');

    // 5. Reopen the closed month as the owner, with a reason.
    await page.goto(`/close/${closed}`);
    await page.getByTestId('reopen-month').click();
    await page.getByTestId('reopen-reason').fill('A packaging bill for the month came in late');
    await page.getByTestId('confirm-reopen').click();
    await expect(page.getByTestId('reopened-note')).toContainText(
      'A packaging bill for the month came in late',
    );
    await expect(page.getByTestId('close-month')).toBeVisible();
    await shot(page, info, 'reopened');

    // 6. The statements and the close checklist template read the same books.
    await page.goto(`/reports/profit-and-loss?period=month&month=${closed}`);
    await expect(page.getByTestId('profit-and-loss')).toContainText('Work done, not billed yet (revenue)');
    await shot(page, info, 'profit-and-loss');
    await expectNoPageScroll(page);
    await page.goto(`/reports/balance-sheet?asOf=${closed}-28`);
    await expect(page.getByTestId('bs-balanced')).toContainText('Balanced to the cent');
    await shot(page, info, 'balance-sheet');
    await expectNoPageScroll(page);
    await page.goto('/settings/close');
    await expect(page.getByTestId('close-template-row')).toHaveCount(3);
    await shot(page, info, 'settings-close');
    await expectNoPageScroll(page);
    await page.goto(`/close/${closed}`);

    // 7a. Seed step 10 leaves a WMS draft dated on the month's last day, so the drafts step blocks.
    // Clear it the way the step says: open each draft from the step and delete it (a draft has no number).
    const drafts = page.locator('[data-testid="close-step"][data-step="invoices_sent"]');
    for (let left = 0; left < 10 && (await drafts.getAttribute('data-status')) === 'blocked'; left += 1) {
      await drafts
        .getByRole('link', { name: /draft for/ })
        .first()
        .click();
      await page.getByRole('button', { name: 'Delete draft' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete draft' }).click();
      await expect(page).not.toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
      await page.goto(`/close/${closed}`);
    }
    await expect(drafts).toHaveAttribute('data-status', 'done');

    // 7. Close it again: tick the warnings and the tasks, review the accrual (the Apex example), close.
    await tickAll(page, () => page.locator('[data-testid^="tick-"]'));
    await tickAll(page, () => page.getByTestId('close-task'));
    // The review starts from Pulse's earned and billed per customer (seed step 10 leaves Pulse work
    // not billed yet), so the Apex row adds its $3,500.00 to what is already there.
    const fromPulse = cents(await page.getByTestId('accrual-total').innerText());
    await page.getByTestId('accrual-add').click();
    const row = page.getByTestId('accrual-row').last();
    await row.getByTestId('accrual-earned').fill('12,500.00');
    await row.getByTestId('accrual-billed').fill('9,000.00');
    const toBook = fromPulse + 350_000;
    await expect(page.getByTestId('accrual-total')).toHaveText(dollars(toBook));
    await page.getByTestId('accrual-save').click();
    await expect(page.getByTestId('accrual-reviewed')).toContainText(`${dollars(toBook)} to book`);
    await expect(page.getByTestId('close-month')).toBeEnabled();
    await shot(page, info, 'ready-to-close');
    await page.getByTestId('close-month').click();
    await page.getByTestId('confirm-close').click();
    await expect(page.getByTestId('closed-banner')).toBeVisible({ timeout: 60_000 });
    await shot(page, info, 'closed-again');
    const state = await one<{ status: string; accruals: number }>(
      `select p.status, (select count(*)::int from ledger.accruals a where a.org_id = p.org_id and a.period_month = p.period_month and a.replaced_at is null and a.total_cents = ${toBook}) as accruals
         from ledger.periods p where p.org_id = ${ORG} and p.period_month = '${closed}-01'`,
    );
    expect(state).toEqual({ status: 'closed', accruals: 1 });
  } finally {
    await context.close();
  }
});

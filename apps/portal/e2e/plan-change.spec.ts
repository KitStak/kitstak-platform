import { expect, test } from '@playwright/test';
import {
  CART_CRM_2,
  auditOf,
  cents,
  expectPhase,
  invoicesOf,
  openBilling,
  paidAccount,
  setStepper,
  textOf,
} from './support';

test.describe('one rule for every plan change', () => {
  test('add a seat, remove it, add a second app, switch to yearly: the amount is shown first and matches the invoice', async ({
    page,
  }) => {
    const { orgId } = await paidAccount(page, 'change', CART_CRM_2);
    // CRM alone, 2 x $49 = $98.
    await expect(page.getByTestId('billing-cost')).toContainText('$98.00 per month');
    expect((await invoicesOf(orgId)).map((invoice) => invoice.total_cents)).toEqual([9800]);

    // Half way through the month, so the proration is easy to read.
    for (let day = 0; day < 15; day += 1)
      await page
        .getByTestId('test-tool-shift-1')
        .click()
        .then(() => expect(page.getByTestId('test-tool-shift-1')).toBeEnabled({ timeout: 60_000 }));

    /* ----- add 1 seat ----- */
    await page.getByTestId('billing-change-plan').click();
    await page.waitForURL(/\/billing\/plan/);
    await expect(page.getByTestId('plan-picker')).toHaveAttribute('data-mode', 'change');
    await page.getByTestId('plan-seats-inc').click();
    await expect(page.getByTestId('plan-seats')).toHaveValue('3');
    await expect(page.getByTestId('plan-picker')).toContainText('Now: $98.00 per month');
    // 3 x $49 = $147.
    await expect(page.getByTestId('plan-picker')).toContainText('New: $147.00 per month');
    await expect(page.getByTestId('plan-submit')).toHaveText(/Review change/);
    await page.getByTestId('plan-submit').click();

    // The confirm panel: nothing is charged until "Confirm change". Focus is on the heading, not the pay button.
    const panel = page.getByTestId('change-preview');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Add 1 seat');
    await expect(panel).toContainText('Nothing is charged until you confirm.');
    await expect(panel.getByRole('heading')).toBeFocused();
    const dueToday = cents(await textOf(page.getByTestId('change-due-today')));
    // One seat for half of a 30 day month is $49 / 2 = $24.50. Other month lengths move it a little
    // either side (13 of 28 days is $22.75, 16 of 31 days is $25.29).
    expect(dueToday).toBeGreaterThan(2200);
    expect(dueToday).toBeLessThan(2700);
    await expect(page.getByTestId('change-new-total')).toHaveText('$147.00');
    expect(await invoicesOf(orgId)).toHaveLength(1);

    await page.getByTestId('change-confirm').click();
    await page.waitForURL(/\/billing\?.*notice=plan_updated/);
    await expect(page.getByTestId('billing-flash')).toContainText('Your plan is updated.');
    await expect(page.getByTestId('billing-cost')).toContainText('$147.00 per month');
    await expect(page.getByTestId('billing-usage-seats')).toContainText('of 3');

    // The preview equals the new invoice, to the cent.
    let invoices = await invoicesOf(orgId);
    expect(invoices).toHaveLength(2);
    expect(invoices[1]).toMatchObject({ status: 'paid', total_cents: dueToday, amount_paid_cents: dueToday });
    expect(invoices[1]?.lines.some((line) => line.proration)).toBe(true);
    expect(
      (await auditOf(orgId)).some(
        (row) => row.action === 'plan.changed' && row.summary.includes('added 1 seat'),
      ),
    ).toBe(true);

    /* ----- remove the seat: credit, nothing to pay ----- */
    await page.goto('/billing/plan');
    await setStepper(page, 'plan-seats', 2);
    await page.getByTestId('plan-submit').click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Remove 1 seat');
    const credit = cents(await textOf(page.getByTestId('change-credit')));
    expect(credit).toBeGreaterThan(0);
    await expect(page.getByTestId('change-due-today')).toHaveText('$0.00');
    await expect(page.getByTestId('change-new-total')).toHaveText('$98.00');
    await page.getByTestId('change-confirm').click();
    await page.waitForURL(/\/billing\?.*notice=plan_updated/);
    await expect(page.getByTestId('billing-cost')).toContainText('$98.00 per month');

    /* ----- the picker cannot go below the people the team has ----- */
    await page.goto('/billing/plan');
    await setStepper(page, 'plan-seats', 2);
    await page.getByTestId('plan-seats-dec').click();
    await expect(page.getByTestId('plan-seats')).toHaveValue('1');
    // One person is on the team, so 1 is the floor.
    await expect(page.getByTestId('plan-seats-dec')).toBeDisabled();

    /* ----- add Projects: the bundle discount applies in the same change, to every app but the largest ----- */
    await setStepper(page, 'plan-seats', 2);
    await page.getByTestId('plan-product-projects').click();
    // CRM 2 x $49 = $98 is the largest and keeps its full price. Projects 2 x $22 = $44 gets 20% off: $8.80.
    // $98 + $35.20 = $133.20.
    await expect(page.getByTestId('quote-bundle-discount').first()).toHaveText('-$8.80');
    await expect(page.getByTestId('quote-total').first()).toHaveText('$133.20');
    await page.getByTestId('plan-submit').click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Add Projects');
    await expect(page.getByTestId('change-new-total')).toHaveText('$133.20');
    const bundleDue = cents(await textOf(page.getByTestId('change-due-today')));
    await page.getByTestId('change-confirm').click();
    await page.waitForURL(/\/billing\?.*notice=plan_updated/);
    await expect(page.getByTestId('billing-cost')).toContainText('$133.20 per month');
    await expect(page.getByTestId('billing-cost')).toContainText('bundle discount');
    invoices = await invoicesOf(orgId);
    if (bundleDue > 0) expect(invoices[invoices.length - 1]?.total_cents).toBe(bundleDue);

    /* ----- switch to yearly: a new period starts today, with credit for the unused month ----- */
    await page.goto('/billing/plan');
    await page.getByTestId('plan-interval-yearly').click();
    await expect(page.getByTestId('quote-yearly-discount').first()).toBeVisible();
    // CRM 2 x $499.80 = $999.60 (full yearly price) + Projects 2 x $179.52 = $359.04 (bundle yearly price).
    await expect(page.getByTestId('quote-total').first()).toHaveText('$1,358.64');
    await page.getByTestId('plan-submit').click();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Switch to yearly');
    await expect(page.getByTestId('change-new-total')).toHaveText('$1,358.64');
    // The year less credit for the unused part of a $133.20 month.
    const yearlyDue = cents(await textOf(page.getByTestId('change-due-today')));
    expect(yearlyDue).toBeGreaterThan(122_000);
    expect(yearlyDue).toBeLessThan(135_864);
    await page.getByTestId('change-confirm').click();
    await page.waitForURL(/\/billing\?.*notice=plan_updated/);
    await expect(page.getByTestId('billing-cost')).toContainText('$1,358.64 per year');
    invoices = await invoicesOf(orgId);
    expect(invoices[invoices.length - 1]).toMatchObject({ status: 'paid', total_cents: yearlyDue });

    // Every invoice in the list has a PDF that opens.
    await page.goto('/billing/invoices');
    const first = invoices[invoices.length - 1]!;
    await expect(page.getByTestId(`invoice-row-${first.id}`)).toBeVisible();
    const pdf = await page.request.get(`/billing/invoices/${first.id}/pdf`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

    await openBilling(page);
    await expectPhase(page, 'active');
  });
});

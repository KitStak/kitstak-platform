import { expect, test } from '@playwright/test';
import type { PlanSelection } from '@kitstak/billing/catalog';
import { cents, paidAccount, textOf } from './support';

/**
 * Review round 3, under the 2026-12-07 rule: the bundle discount is 20% off every app but the largest.
 * Removing an app ends the discount on the apps that stay. The confirm panel says so before anyone
 * confirms, and every sentence names the real cause.
 */
const CRM_PULSE: PlanSelection = {
  products: ['crm', 'pulse'],
  seats: 7,
  warehouses: 1,
  people: 1,
  interval: 'monthly',
};

test.describe('a plan change that starts or ends the bundle discount', () => {
  test('removing Pulse from CRM and Pulse: a plain warning, the new price, and a credit', async ({
    page,
  }) => {
    await paidAccount(page, 'bundleend', CRM_PULSE);
    // CRM 7 x $49 = $343 is the largest app and pays full price. Pulse gets 20% off: $135.20. $478.20.
    await expect(page.getByTestId('billing-cost')).toContainText('$478.20 per month');
    // A few days into the month, so there is something to prorate.
    for (let day = 0; day < 8; day += 1)
      await page
        .getByTestId('test-tool-shift-1')
        .click()
        .then(() => expect(page.getByTestId('test-tool-shift-1')).toBeEnabled({ timeout: 60_000 }));

    await page.goto('/billing/plan');
    await expect(page.getByTestId('plan-picker')).toHaveAttribute('data-mode', 'change');
    await page.getByTestId('plan-product-pulse').click();
    await expect(page.getByTestId('plan-product-pulse')).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('plan-submit').click();

    const panel = page.getByTestId('change-preview');
    await expect(panel).toBeVisible();
    // CRM already paid its full price, so its price does not change and the note names no CRM price.
    // The plan drops to CRM alone, 7 x $49 = $343.
    await expect(page.getByTestId('change-bundle-note')).toHaveText(
      'Removing Pulse ends your 20% bundle discount. Your plan goes from $478.20 to $343.00 per month.',
    );
    await expect(page.getByTestId('change-new-total')).toHaveText('$343.00');
    expect(await textOf(panel)).not.toContain('costs less');
    // Taking an app off never raises the bill now: nothing is due, and the unused Pulse time is credit.
    await expect(page.getByTestId('change-due-today')).toHaveText('$0.00');
    expect(cents(await textOf(page.getByTestId('change-credit')))).toBeGreaterThan(0);
    expect(await textOf(panel)).not.toContain('what you add');
    expect(await textOf(panel)).not.toContain('what you take off');
    // Nothing was charged by looking.
    await page.getByRole('button', { name: 'Go back' }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByTestId('plan-product-pulse')).toHaveAttribute('aria-checked', 'false');
  });

  test('removing WMS from CRM and WMS leaves a credit, and the reason names the app and the CRM price', async ({
    page,
  }) => {
    await paidAccount(page, 'bundlecredit', {
      products: ['crm', 'wms'],
      seats: 5,
      warehouses: 1,
      people: 1,
      interval: 'monthly',
    });
    for (let day = 0; day < 8; day += 1)
      await page
        .getByTestId('test-tool-shift-1')
        .click()
        .then(() => expect(page.getByTestId('test-tool-shift-1')).toBeEnabled({ timeout: 60_000 }));
    await page.goto('/billing/plan');
    await page.getByTestId('plan-product-wms').click();
    await page.getByTestId('plan-submit').click();
    await expect(page.getByTestId('change-preview')).toBeVisible();
    await expect(page.getByTestId('change-bundle-note')).toHaveText(
      // The WMS was the largest app. Without it CRM pays its full $49 again: 5 x $49 = $245.
      'Removing WMS ends your 20% bundle discount. Your CRM goes from $39.20 to $49 per user. Your plan goes from $1,525.00 to $245.00 per month.',
    );
    const note = await textOf(page.getByTestId('change-credit-note'));
    expect(note).toMatch(
      /^That is \$[\d,]+\.\d\d back for WMS, for the \d+ full days left\. Your CRM goes from \$39\.20 to \$49 per user, because the bundle discount needs 2 apps\. That takes \$[\d,]+\.\d\d off the credit\. A day that has started counts as used\.$/,
    );
    // The WMS time back can pass $1,000, so the amounts may have a comma.
    const [back, , less] = [...note.matchAll(/\$([\d,]+\.\d\d)/g)].map((match) =>
      Math.round(Number(match[1]!.replace(/,/g, '')) * 100),
    );
    expect(back! - less!).toBe(cents(await textOf(page.getByTestId('change-credit'))));
    expect(note).not.toContain('what you add');
  });
});

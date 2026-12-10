/**
 * Flow 16 (polish round 3): estimates end to end. The list opens on a full page load (it answered
 * 404 before round 3), a new estimate with a 10% discount is saved and marked as sent, its page
 * opens on a full load and says it was not emailed, the team marks it accepted (Mark declined goes
 * away, "Change to turned down" shows), and Turn into invoice makes a draft invoice with the same
 * total and the discount. A made up estimate number is a real 404.
 *
 * The estimate: Copperline Coffee, 4 x $250.00 = $1,000.00, less 10% = $900.00, no tax.
 */
import { expect, test } from './support/test';
import { resetToSeed } from './support/db';
import { expectNoPageScroll, resetShots, shot } from './support/flow';

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 16: an estimate is made with a discount, marked sent, accepted and turned into an invoice', async ({
  page,
}, info) => {
  // 1. The list, on a full page load.
  const list = await page.goto('/invoices/estimates');
  expect(list?.status()).toBe(200);
  await expect(page.getByTestId('estimate-table')).toBeVisible();
  const missing = await page.goto('/invoices/estimates/EST-99999');
  expect(missing?.status()).toBe(404);

  // 2. A new estimate with a discount.
  await page.goto('/invoices/estimates/new');
  await expect(page.getByTestId('estimate-editor')).toBeVisible();
  await page.getByRole('combobox', { name: 'Customer' }).click();
  await page.keyboard.type('Copperline');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Customer' })).toContainText('Copperline Coffee');
  await page.getByTestId('line-0-description').fill('Spring gift kits');
  await page.getByTestId('line-0-quantity').fill('4');
  await page.getByTestId('line-0-price').fill('250.00');
  await page.getByTestId('add-discount').click();
  await page.getByTestId('discount-value').fill('10');
  const totals = page.getByTestId('editor-totals');
  await expect(totals).toContainText('$1,000.00');
  await expect(totals).toContainText('$900.00');
  await expectNoPageScroll(page);
  await shot(page, info, 'estimate-made');

  // 3. Marked as sent: it takes its EST number, and its page opens on a full load.
  await page.getByTestId('estimate-mark-sent').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page).toHaveURL(/\/invoices\/estimates\/EST-\d+$/);
  const own = await page.goto(page.url());
  expect(own?.status()).toBe(200);
  await expect(page.getByTestId('estimate-not-emailed')).toContainText('Marked as sent. Not emailed.');
  await expect(page.getByTestId('estimate-send')).toHaveText('Email it');
  await shot(page, info, 'estimate-sent');

  // 4. Accepted by the team: Mark declined goes away, the change to turned down shows.
  await page.getByTestId('estimate-mark-accepted').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Mark accepted' }).click();
  await expect(page.getByTestId('estimate-change-declined')).toBeVisible();
  await expect(page.getByTestId('estimate-mark-declined')).toHaveCount(0);
  await expect(page.getByTestId('estimate-not-emailed')).toContainText('it went to the customer another way');

  // 5. Into a draft invoice with the same total and the discount.
  await page.getByTestId('estimate-to-invoice').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Make the invoice' }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('editor-totals')).toContainText('$900.00');
  await shot(page, info, 'estimate-invoiced');
});

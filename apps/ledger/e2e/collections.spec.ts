/**
 * Phase 3 (collections) browser flows, docs/ledger/SPEC.md 14:
 *   flow 1 (the Home part): Owed, Past due and "Needs you" with the seed's items, clicked through to
 *     the missed promise and to approving the waiting write off on Collections;
 *   flow 5 (without the bank match): a payment across two invoices, the rest applied later, a deposit with a fee;
 *   flow 6: a dispute on a line, reminders ask only for the rest, resolved with a credit note.
 * Each flow starts from a fresh Ledger seed of the kitstak org and saves a screenshot per step.
 */
import { expect, test, type Page } from './support/test';
import { resetShots, shot } from './support/flow';
import { LEDGER_STATUS_LABELS } from '@kitstak/ledger-bridge/types';
import { customerCreditCents, customerId, draftOf, invoiceByNumber, resetToSeed } from './support/db';

/** No horizontal page scroll at any width (SPEC 12): wide tables scroll inside their panel. */
async function expectNoPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(1);
}

const cents = (value: string) => {
  const n = BigInt(value);
  const dollars = (n / BigInt(100)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `$${dollars}.${(n % BigInt(100)).toString().padStart(2, '0')}`;
};

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 1: Home shows what is owed, what is past due, and what needs you', async ({ page }, info) => {
  await page.goto('/');
  const headline = page.getByTestId('money-headline');
  await expect(headline).toContainText('Customers owe you');
  await expect(headline).toContainText('of it is past due');
  await expect(headline).toContainText('You owe');
  const needs = page.getByTestId('needs-you');
  await expect(needs).toContainText('1 promise to pay was missed');
  await expect(needs).toContainText('1 write off is waiting for your approval');
  await expect(needs).toContainText('1 dispute is open');
  await expect(needs).toContainText('is past due. Follow up in Collections');
  await expectNoPageScroll(page);
  await shot(page, info, 'home');

  // Each item takes you to a list where you act on it. The missed promise first: NovaForge's, with
  // the follow up buttons right there.
  await needs.getByRole('link', { name: /promise to pay was missed/ }).click();
  await expect(page).toHaveURL(/\/collections#missed-promises$/);
  const missed = page.getByTestId('promises-missed');
  await expect(missed).toBeInViewport();
  const nova = missed.getByTestId('promise-missed').filter({ hasText: 'NovaForge' });
  await expect(nova).toContainText('The money did not come in.');
  await expect(nova).toContainText('Still owes money');
  await expect(nova.getByTestId('follow-up-actions')).toBeVisible();
  await expectNoPageScroll(page);
  await shot(page, info, 'missed-promises');

  // The waiting write off: Pixel & Pine's, above the bookkeeper's limit. The owner approves it from
  // the list, without opening the invoice.
  await page.goto('/');
  await page
    .getByTestId('needs-you')
    .getByRole('link', { name: /write off is waiting/ })
    .click();
  await expect(page).toHaveURL(/\/collections#waiting-approval$/);
  const waiting = page.getByTestId('write-offs-waiting');
  await expect(waiting).toBeInViewport();
  const row = waiting.getByTestId('write-off-waiting').filter({ hasText: 'INV-1030' });
  await expect(row).toContainText('Pixel');
  await expect(row.getByTestId('decline-write-off')).toBeVisible();
  await expectNoPageScroll(page);
  await shot(page, info, 'write-off-waiting');
  await row.getByTestId('approve-write-off').click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('comes off INV-1030');
  await confirm.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('write-offs-waiting')).toHaveCount(0);
  await shot(page, info, 'write-off-approved');

  // Home no longer asks, and the invoice shows it written off.
  await page.goto('/');
  // Only the write off item goes: the seed's expense still waits for this owner's approval.
  await expect(page.getByTestId('needs-you')).toContainText('Follow up in Collections');
  await expect(page.getByTestId('needs-you')).not.toContainText(/write offs? (is|are) waiting/);
  await page.goto('/invoices/INV-1030');
  await expect(page.getByTestId('invoice-write-offs')).toContainText('Written off');
  await shot(page, info, 'invoice-written-off');
});

test('flow 5: a payment across two invoices, the rest applied later, then deposited with a fee', async ({
  page,
}, info) => {
  const summit = await customerId('SMT');
  const draft = await draftOf('SMT');

  // A third open invoice for Summit Trail: their draft, marked as sent.
  await page.goto(`/invoices/${draft.id}`);
  await page.getByTestId('mark-sent').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page).toHaveURL(/\/invoices\/INV-\d+$/);
  const third = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);
  await shot(page, info, 'third-invoice-sent');

  // Record 7,856.50: all of INV-1031 (3,943.00), all of INV-1040 (3,356.50), 557.00 left as credit.
  await page.goto(`/payments/new?customer=${summit}`);
  await expect(page.getByTestId('apply-grid')).toBeVisible();
  await page.getByTestId('payment-amount').fill('7856.50');
  await page.getByLabel('Amount for INV-1031').fill('3943.00');
  await page.getByLabel('Amount for INV-1040').fill('3356.50');
  await page.getByLabel(`Amount for ${third}`).fill('');
  await expect(page.getByTestId('applied-total')).toHaveText('$7,299.50');
  await expect(page.getByTestId('unapplied-total')).toHaveText('$557.00');
  await expectNoPageScroll(page);
  await shot(page, info, 'apply-grid');
  await page.getByTestId('record-payment').click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('$557.00 kept as their credit');
  await confirm.getByRole('button', { name: 'Record payment' }).click();
  await expect(page).toHaveURL(/\/payments\/PMT-\d+$/);
  const paymentNumber = decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);
  const detail = page.getByTestId('payment-detail');
  await expect(detail).toContainText('Credit left');
  await expect(page.getByRole('heading', { name: 'Apply the $557.00 credit' })).toBeVisible();
  await shot(page, info, 'payment-with-credit');

  // Apply the credit to the third invoice from the payment page.
  const form = page.getByTestId('apply-credit-form');
  await expect(form.getByLabel(`Amount for ${third}`)).toHaveValue('557.00');
  await form.getByTestId('apply-credit-submit').click();
  await expect(page.getByTestId('apply-credit-form')).toHaveCount(0);
  await expect(page.getByTestId('payment-applications')).toContainText(third);
  await expect(detail).toContainText('$0.00');
  await expectNoPageScroll(page);
  await shot(page, info, 'credit-applied');

  // Deposit it alone, less a 12.50 card fee.
  await page.goto('/payments?tab=deposits');
  const deposit = page.getByTestId('deposit-form');
  // The list must be drawn before it is read (`all()` does not wait: an empty list left PMT-1001
  // ticked), and a click that lands before the page has hydrated does nothing, so click each other
  // payment until it shows unticked.
  await expect(deposit.getByRole('checkbox', { name: `Include ${paymentNumber}` })).toBeVisible();
  for (const box of await deposit.getByRole('checkbox').all()) {
    const label = (await box.getAttribute('aria-label')) ?? '';
    if (label.includes(paymentNumber)) continue;
    await expect(async () => {
      if ((await box.getAttribute('aria-checked')) === 'true') await box.click();
      await expect(box).toHaveAttribute('aria-checked', 'false', { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  }
  await expect(deposit.getByRole('checkbox', { name: `Include ${paymentNumber}` })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await deposit.getByLabel('Fee taken by the bank or card company').fill('12.50');
  await expect(deposit).toContainText('1 payment, $7,856.50');
  await expect(deposit).toContainText('$7,844.00 into the bank');
  await shot(page, info, 'deposit-form');
  await deposit.getByTestId('deposit-submit').click();
  const made = page.getByTestId('deposits-table').getByRole('row').filter({ hasText: paymentNumber });
  await expect(made).toContainText('$12.50');
  await expect(made).toContainText('$7,844.00');
  await expectNoPageScroll(page);
  await shot(page, info, 'deposited');

  // The invoices: two paid, the third partly paid; the customer has no credit left.
  for (const [number, status, balance] of [
    ['INV-1031', 'paid', '0'],
    ['INV-1040', 'paid', '0'],
    [third, 'partially_paid', (BigInt(draft.balance) - BigInt(55700)).toString()],
  ] as const) {
    expect(await invoiceByNumber(number)).toMatchObject({ status, balance });
    await page.goto(`/invoices/${number}`);
    await expect(page.getByTestId('invoice-detail')).toContainText(LEDGER_STATUS_LABELS[status]);
    await expect(page.getByTestId('balance')).toHaveText(cents(balance));
  }
  await shot(page, info, 'third-invoice-partly-paid');
  expect(await customerCreditCents('SMT')).toBe(BigInt(0));
  await page.goto('/payments?tab=unapplied');
  await expect(page.getByText(paymentNumber)).toHaveCount(0);
  await shot(page, info, 'no-credit-left');
});

test('flow 6: a disputed line, reminders ask only for the rest, resolved with a credit note', async ({
  page,
}, info) => {
  const before = await invoiceByNumber('INV-1042');
  expect(before.balance).toBe('798566');
  const disputed = BigInt(762200); // the storage line, Storage, pallet months, no tax
  const rest = BigInt(before.balance) - disputed;

  await page.goto('/invoices/INV-1042');
  const storage = page
    .getByTestId('invoice-lines')
    .getByRole('row')
    .filter({ hasText: 'Storage, pallet months' });
  await storage.getByTestId('open-dispute').click();
  const dialog = page.getByTestId('dispute-dialog');
  await dialog.getByTestId('dispute-reason').fill('Says 8 pallets left before the month began.');
  await shot(page, info, 'dispute-dialog');
  await dialog.getByTestId('dispute-save').click();
  await expect(dialog).toHaveCount(0);
  await expect(storage).toContainText('In dispute');

  // Getting paid: the balance, what is in dispute, and what reminders ask for.
  const gettingPaid = page.getByTestId('getting-paid');
  await expect(gettingPaid).toContainText(`In dispute${cents(disputed.toString())}`);
  await expect(gettingPaid).toContainText(`Reminders ask for${cents(rest.toString())}`);
  await expectNoPageScroll(page);
  await shot(page, info, 'getting-paid-undisputed');

  // The reminder preview asks for the undisputed balance only.
  await page.getByTestId('reminder-preview-open').click();
  const preview = page.getByTestId('invoice-reminder-preview');
  await expect(preview.getByTestId('reminder-ask')).toHaveText(cents(rest.toString()));
  await expect(preview.getByTestId('reminder-dispute-note')).toContainText(
    `${cents(disputed.toString())} is in dispute`,
  );
  await expect(preview.getByTestId('reminder-text')).toContainText(`INV-1042: ${cents(rest.toString())}`);
  await expect(preview.getByTestId('reminder-text')).not.toContainText(cents(before.balance));
  await shot(page, info, 'reminder-preview');
  await preview.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();

  // Resolve: agree to credit 3,000.00 of it.
  const agreed = BigInt(300000);
  await page.getByTestId('invoice-disputes').getByTestId('resolve-credit').click();
  await page.getByTestId('resolve-amount').fill('3000.00');
  await shot(page, info, 'resolve-dialog');
  await page.getByTestId('resolve-credit-confirm').click();
  const after = (BigInt(before.balance) - agreed).toString();
  await expect(page.getByTestId('balance')).toHaveText(cents(after));
  const disputes = page.getByTestId('invoice-disputes');
  await expect(disputes).toContainText('Credited');
  await expect(disputes).toContainText(/CN-\d{4}/);
  const note = /CN-\d{4}/.exec((await disputes.textContent()) ?? '')![0];
  expect(note).toBe('CN-1002');
  expect(await invoiceByNumber('INV-1042')).toMatchObject({ status: 'partially_paid', balance: after });
  expect(await invoiceByNumber(note)).toMatchObject({ status: 'applied', balance: '0' });
  await expect(page.getByText('Reminders ask for')).toHaveCount(0);
  await expectNoPageScroll(page);
  await shot(page, info, 'dispute-credited');
});

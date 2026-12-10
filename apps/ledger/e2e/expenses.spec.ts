/**
 * Phase 5 (expenses) browser flows, docs/ledger/SPEC.md 14:
 *   flow 8: a submitter adds an expense with a photo of the receipt (camera first on a phone); the
 *   approver approves it; the bookkeeper pays it back and Owed to people goes down;
 *   flow 12 (the Ledger part): a submitter sees only Expenses, only their own, and no amount anywhere
 *   else (the DOM is scanned for the currency symbol).
 * Each flow starts from a fresh Ledger seed of the kitstak org and saves a screenshot per step.
 */
import { expect, test } from './support/test';
import { one, resetToSeed } from './support/db';
import { expectNoPageScroll, photo, resetShots, shot, signedIn } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 8: an expense with a receipt is sent from a phone or a desk, approved, then paid back', async ({
  browser,
}, info) => {
  const submitter = await signedIn(browser, info, 'j.okafor@kitstak.io');
  const approver = await signedIn(browser, info, 'ops.manager@kitstak.io');
  const bookkeeper = await signedIn(browser, info, 'finance@kitstak.io');
  const mine = await submitter.newPage();
  const approve = await approver.newPage();
  const books = await bookkeeper.newPage();
  try {
    const before = await one<{ net: string }>(
      `select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = ${ORG} and a.system_key = 'reimbursements'`,
    );

    // 1. The submitter lands on Expenses and starts a new one: the receipt comes first.
    await mine.goto('/');
    await expect(mine).toHaveURL(/\/expenses/);
    await mine.getByTestId('new-expense').click();
    await expect(mine.getByTestId('expense-editor')).toBeVisible();
    if (info.project.name.startsWith('phone'))
      await expect(mine.getByTestId('receipt-take-photo')).toBeVisible();
    await shot(mine, info, 'submitter-camera-first');
    await mine
      .getByTestId('receipt-input')
      .setInputFiles({ name: 'staples-receipt.png', mimeType: 'image/png', buffer: photo() });
    await expect(mine.getByTestId('receipt-ok')).toBeVisible();
    await mine.getByTestId('expense-amount').fill('42.10');
    await mine.getByRole('radio', { name: 'My own money' }).click();
    await mine.getByTestId('expense-merchant').fill('Staples');
    await mine.getByRole('combobox', { name: 'Category' }).click();
    await mine.keyboard.type('Office and admin');
    await mine.keyboard.press('Enter');
    await expectNoPageScroll(mine);
    await expect(mine.getByRole('combobox', { name: 'Category' })).toContainText('Office and admin');
    await shot(mine, info, 'submitter-filled');
    await mine.getByTestId('expense-submit').click();
    await expect(mine).toHaveURL(/\/expenses\/EXP-\d+$/);
    const number = decodeURIComponent(new URL(mine.url()).pathname.split('/').pop()!);
    await expect(mine.getByTestId('expense-approval-callout')).toContainText('Waiting for');
    await expect(mine.getByTestId('expense-approve')).toHaveCount(0);
    await shot(mine, info, 'submitter-sent');

    // 2. The approver sees it waiting for them, with the receipt, and approves it.
    await approve.goto('/expenses?tab=waiting');
    const row = approve.getByTestId('expense-row').filter({ hasText: number });
    await expect(row).toBeVisible();
    await expectNoPageScroll(approve);
    await shot(approve, info, 'approver-queue');
    await row.getByRole('link', { name: number }).click();
    await expect(approve.getByTestId('expense-receipts').getByRole('img')).toBeVisible();
    await approve.getByTestId('expense-approve').click();
    await approve.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
    await expect(approve.getByTestId('expense-approved-callout')).toContainText('owed $42.10');
    await shot(approve, info, 'approver-approved');

    // 3. The bookkeeper pays it back with the other two waiting, in one payment.
    await books.goto('/expenses/pay');
    await expect(books.getByTestId('pay-back')).toBeVisible();
    for (const label of await books.getByTestId('payback-row').all())
      await label.getByRole('checkbox').click();
    await expect(books.getByTestId('payback-total')).toContainText('$93.85');
    await expectNoPageScroll(books);
    await shot(books, info, 'bookkeeper-picks');
    await books.getByTestId('payback-record').click();
    await books.getByRole('alertdialog').getByRole('button', { name: 'Record payment' }).click();
    await expect(books.getByText('Nobody is waiting to be paid back')).toBeVisible();
    await expect(books.getByTestId('payback-history')).toContainText('RP-1002');
    await shot(books, info, 'bookkeeper-paid');
    const after = await one<{ net: string }>(
      `select coalesce(sum(l.credit_cents - l.debit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = ${ORG} and a.system_key = 'reimbursements'`,
    );
    expect(BigInt(before.net)).toBe(BigInt(5175));
    expect(BigInt(after.net)).toBe(BigInt(0));

    // 4. The submitter sees it paid back.
    await mine.goto(`/expenses/${number}`);
    await expect(mine.getByTestId('expense-paid-callout')).toContainText('Paid back');
    await shot(mine, info, 'submitter-paid-back');
  } finally {
    await submitter.close();
    await approver.close();
    await bookkeeper.close();
  }
});

test('flow 12: a submitter sees only their own expenses, and no amount anywhere else', async ({
  browser,
}, info) => {
  const submitter = await signedIn(browser, info, 'j.okafor@kitstak.io');
  const page = await submitter.newPage();
  try {
    await page.goto('/expenses');
    await expect(page.getByTestId('expenses-table')).toBeVisible();
    // Only their own: no tabs for others, and nobody else's stores.
    await expect(page.getByTestId('expenses-tab-all')).toHaveCount(0);
    const text = await page.locator('main').innerText();
    for (const theirs of ['Harbor Grill', "Lowe's", 'Shell', 'Amazon Business', 'LabelPro'])
      expect(text).not.toContain(theirs);
    for (const own of ['Home Depot', 'Uline', 'City parking', 'Speedway', 'Walmart'])
      expect(text).toContain(own);
    await expectNoPageScroll(page);
    await shot(page, info, 'submitter-own-list');
    // The navigation shows Expenses only. Found by test id, not by name: a link's name carries its
    // badge words, so a name check could pass with the link still there.
    const hidden = [
      'home',
      'invoices',
      'bills',
      'collections',
      'bank',
      'close',
      'customers',
      'payments',
      'journal',
      'reports',
    ];
    if (await page.getByTestId('top-nav').isVisible()) {
      await expect(page.getByTestId('nav-expenses')).toBeVisible();
      for (const id of hidden) await expect(page.getByTestId(`nav-${id}`)).toHaveCount(0);
      if (await page.getByTestId('nav-more').isVisible()) {
        await page.getByTestId('nav-more').click();
        for (const id of hidden) await expect(page.getByTestId(`nav-${id}`)).toHaveCount(0);
        await page.keyboard.press('Escape');
      }
    } else {
      await page.getByTestId('mobile-nav-trigger').click();
      await expect(page.getByTestId('mobile-nav-expenses')).toBeVisible();
      for (const id of hidden) await expect(page.getByTestId(`mobile-nav-${id}`)).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
    // Every other screen shows no amount.
    for (const path of [
      '/',
      '/invoices',
      '/bills',
      '/collections',
      '/customers',
      '/payments',
      '/journal',
      '/reports',
    ]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      if (new URL(page.url()).pathname.startsWith('/expenses')) continue;
      const body = await page.locator('body').innerText();
      expect(body, `${path} shows an amount to a submitter`).not.toContain('$');
    }
    await shot(page, info, 'submitter-invoices-blocked');
    // Someone else's expense reads as not there, page and API.
    const theirs = await one<{ number: string }>(
      `select number from ledger.expenses where org_id = ${ORG} and merchant = 'Harbor Grill'`,
    );
    const response = await page.request.get(`/api/v1/expenses/${theirs.number}`);
    expect(response.status()).toBe(404);
    await page.goto(`/expenses/${theirs.number}`);
    await expect(page.locator('body')).not.toContainText('Harbor Grill');
  } finally {
    await submitter.close();
  }
});

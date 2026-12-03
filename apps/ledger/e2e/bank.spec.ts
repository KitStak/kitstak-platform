/**
 * Phase 6 (bank import and matching) browser flow, docs/ledger/SPEC.md 14:
 *   flow 9: import the seed's CSV and OFX statements; import again and nothing is added; match all
 *   but 3; reconcile to 0.
 * The seed brings the two statements in and finance@ confirms every suggestion, leaving the 3
 * planned lines (a check nobody recorded, the monthly service fee, a card charge with no receipt).
 * Here the bookkeeper brings both files in again (nothing new), fixes the 3 lines from the line
 * itself (the rule fills in the fee), and reconciles both accounts to a $0.00 difference.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './support/test';
import { one, resetToSeed } from './support/db';
import { seedStatementsDir } from '../src/server/db/seed/output-dir';
import { expectNoPageScroll, resetShots, shot, signedIn } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;

function seedFile(prefix: string): { name: string; buffer: Buffer } {
  const dir = seedStatementsDir();
  const name = readdirSync(dir).find((file) => file.startsWith(prefix));
  if (!name) throw new Error(`No ${prefix} file in ${dir}. Run the Ledger seed first.`);
  return { name, buffer: readFileSync(path.join(dir, name)) };
}

async function importAgain(page: Page, accountName: string, file: { name: string; buffer: Buffer }) {
  await page.goto('/bank');
  await page
    .getByTestId('bank-account-card')
    .filter({ hasText: accountName })
    .getByRole('link', { name: accountName })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: accountName })).toBeVisible();
  await page.getByTestId('bank-import').first().click();
  const answer = page.waitForResponse((response) => response.url().includes('/api/v1/bank/statements'));
  await page
    .getByTestId('bank-import-file')
    .setInputFiles({
      name: file.name,
      mimeType: file.name.endsWith('.csv') ? 'text/csv' : 'application/x-ofx',
      buffer: file.buffer,
    });
  expect(((await (await answer).json()) as { data?: { newCount: number } }).data?.newCount).toBe(0);
  const check = page.getByTestId('bank-import-check');
  await expect(check).toBeVisible();
  await expect(check.getByText('New lines').locator('..')).toContainText('0');
  await expect(page.getByRole('button', { name: 'Nothing new, open the account' })).toBeVisible();
}

async function reconcileToZero(page: Page, info: Parameters<typeof shot>[1], name: string) {
  await page.getByTestId('bank-reconcile').click();
  await expect(page.getByTestId('reconcile-figures')).toBeVisible();
  await expect(page.getByTestId('reconcile-difference')).toHaveText('$0.00');
  await shot(page, info, `${name}-reconcile-zero`);
  await page.getByTestId('reconcile-finish').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('reconcile-history')).toContainText('Finished');
}

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('flow 9: statements in twice add nothing, all but 3 lines match, both accounts reconcile to 0', async ({
  browser,
}, info) => {
  const context = await signedIn(browser, info, 'finance@kitstak.io');
  const page = await context.newPage();
  try {
    const before = await one<{ lines: number; unmatched: number }>(
      `select count(*)::int as lines, count(*) filter (where status = 'unmatched')::int as unmatched from ledger.bank_lines where org_id = ${ORG}`,
    );
    expect(before.unmatched).toBe(3);

    // 1. Bank shows both accounts, with lines to match.
    await page.goto('/bank');
    await expect(page.getByTestId('bank-accounts')).toContainText('Checking');
    await expect(page.getByTestId('bank-accounts')).toContainText('Company card');
    await shot(page, info, 'bank-overview');
    await expectNoPageScroll(page);

    // 2. The same CSV and OFX again: nothing new.
    await importAgain(page, 'Checking', seedFile('kitstak-checking-'));
    await shot(page, info, 'import-again-nothing-new');
    await page.keyboard.press('Escape');
    await importAgain(page, 'Company card', seedFile('kitstak-card-'));
    await page.keyboard.press('Escape');
    expect(
      (
        await one<{ lines: number }>(
          `select count(*)::int as lines from ledger.bank_lines where org_id = ${ORG}`,
        )
      ).lines,
    ).toBe(before.lines);

    // 3. Checking: 2 lines wait. The fee is filled in by the rule; the check was a refund nobody recorded.
    await page.goto('/bank');
    await page
      .getByTestId('bank-account-card')
      .filter({ hasText: 'Checking' })
      .getByTestId('bank-match-lines')
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Checking' })).toBeVisible();
    const lines = page.getByTestId('bank-line');
    await expect(lines).toHaveCount(2);
    await shot(page, info, 'checking-to-match');
    await expectNoPageScroll(page);
    const fee = lines.filter({ hasText: 'MONTHLY SERVICE FEE' });
    await expect(fee.getByTestId('bank-rule-hint')).toContainText('6800 Bank and card fees');
    await fee.getByTestId('bank-create').click();
    await page.getByTestId('bank-create-confirm').click();
    await expect(page.getByTestId('bank-line')).toHaveCount(1);
    const check = page.getByTestId('bank-line').filter({ hasText: 'CHECK 1187' });
    await check.getByTestId('bank-create').click();
    await page.getByRole('radio', { name: /Other spending or a fee/ }).check();
    await page.getByRole('combobox', { name: 'Account' }).click();
    await page.getByPlaceholder('Search accounts').fill('4900');
    await page.getByRole('option', { name: /4900/ }).click();
    await page.getByTestId('bank-create-confirm').click();
    await expect(page.getByText('Every line is matched')).toBeVisible();
    await reconcileToZero(page, info, 'checking');

    // 4. The card: the Amazon charge with no receipt becomes other spending.
    await page.goto('/bank');
    await page
      .getByTestId('bank-account-card')
      .filter({ hasText: 'Company card' })
      .getByTestId('bank-match-lines')
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Company card' })).toBeVisible();
    const amazon = page.getByTestId('bank-line').filter({ hasText: 'AMZN' });
    await amazon.getByTestId('bank-create').click();
    await page.getByRole('radio', { name: /Other spending or a fee/ }).check();
    await page.getByRole('combobox', { name: 'Account' }).click();
    await page.getByPlaceholder('Search accounts').fill('5200');
    await page.getByRole('option', { name: /5200/ }).click();
    await page.getByTestId('bank-create-confirm').click();
    await expect(page.getByText('Every line is matched')).toBeVisible();
    await reconcileToZero(page, info, 'card');

    // 5. Every line is decided by a person, and both reconciliations are finished at their statement balance.
    const after = await one<{ unmatched: number; nobody: number; finished: number }>(
      `select (select count(*)::int from ledger.bank_lines where org_id = ${ORG} and status = 'unmatched') as unmatched,
              (select count(*)::int from ledger.bank_matches where org_id = ${ORG} and confirmed_by is null) as nobody,
              (select count(*)::int from ledger.reconciliations where org_id = ${ORG} and status = 'finished' and cleared_cents = statement_end_balance_cents) as finished`,
    );
    expect(after).toEqual({ unmatched: 0, nobody: 0, finished: 2 });
    await page.goto('/');
    await expect(page.getByTestId('home-cash')).toBeVisible();
    await shot(page, info, 'home-cash');
  } finally {
    await context.close();
  }
});

test('a bank account fits a 390 px phone: no field, tab or button runs past the right edge', async ({
  browser,
}, info) => {
  const context = await signedIn(browser, info, 'admin@kitstak.io');
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/bank');
  const href = await page.locator('main a[href^="/bank/"]').first().getAttribute('href');
  expect(href).toBeTruthy();
  for (const view of ['to_match', 'all']) {
    await page.goto(`${href}?view=${view}`);
    await expect(page.getByTestId('bank-line-filter')).toBeVisible();
    await expectNoPageScroll(page);
    // Every visible element in the page body ends inside the screen, unless it sits in its own scroller (the tab row).
    const past = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const scrolls = (node: Element | null): boolean => {
        for (let at = node?.parentElement ?? null; at && at !== document.body; at = at.parentElement)
          if (/auto|scroll|hidden/.test(getComputedStyle(at).overflowX)) return true;
        return false;
      };
      return [...document.querySelectorAll('main *')]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.right > width + 1 && !scrolls(el);
        })
        .map((el) => `${el.tagName.toLowerCase()} ${(el.textContent ?? '').trim().slice(0, 40)}`);
    });
    expect(past, `elements past the right edge on ${view}`).toEqual([]);
  }
  await context.close();
});

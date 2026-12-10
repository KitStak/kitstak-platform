/**
 * Phase 10 browser flow 15, docs/ledger/SPEC.md 14: an axe scan with no serious or critical issues
 * on Home, Invoices, invoice detail, Collections, Bills, Bank matching and Close, plus the Phase 10
 * screens (reports, the audit log, the import center, the move from QuickBooks, Settings General
 * and Sample data). WCAG 2.1 A and AA rules, light and dark, 1440 and 390 wide (the 4 projects).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './support/test';
import { one, resetToSeed } from './support/db';
import { resetShots } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;

test.beforeAll(async () => {
  await resetToSeed();
});

test.beforeEach(() => {
  resetShots();
});

test('flow 15: axe finds no serious issues on the main screens', async ({ page }) => {
  const invoice = await one<{ id: string }>(
    `select id from ledger.invoices where org_id = ${ORG} and number = 'INV-1042'`,
  );
  const checking = await one<{ id: string }>(
    `select b.id from ledger.bank_accounts b join ledger.accounts a on a.id = b.account_id where b.org_id = ${ORG} and a.system_key = 'default_bank'`,
  );
  const pages: readonly [string, string][] = [
    ['Home', '/'],
    ['Invoices', '/invoices'],
    ['Invoice detail', `/invoices/${invoice.id}`],
    ['Collections', '/collections'],
    ['Bills', '/bills'],
    ['Bank matching', `/bank/${checking.id}`],
    ['Close', '/close'],
    ['Reports', '/reports'],
    ['Audit log', '/reports/audit-log'],
    ['Imports', '/import'],
    ['Move from QuickBooks', '/import/opening'],
    ['Settings, General', '/settings/general'],
    ['Settings, Sample data', '/settings/sample'],
  ];
  const found: string[] = [];
  for (const [name, path] of pages) {
    await page.goto(path);
    await expect(page.locator('main')).toBeVisible();
    // Quiet network when it comes; a dev server that keeps a socket open must not stall the scan.
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const violation of result.violations) {
      if (violation.impact !== 'serious' && violation.impact !== 'critical') continue;
      found.push(
        `${name} (${path}): ${violation.id}, ${violation.impact}: ${violation.nodes
          .slice(0, 3)
          .map((node) => node.target.join(' '))
          .join(' | ')}`,
      );
    }
  }
  expect(found, found.join('\n')).toEqual([]);
});

/**
 * Phase 8 (QuickBooks Online sync) browser flow: Settings, Accounting tool.
 *   1. Not connected: the page says plainly that connecting needs someone from the shop to sign in
 *      to QuickBooks, lists what goes and what stays, and (on a server without the QuickBooks app keys)
 *      says what whoever runs KitStak still adds; a bookkeeper sees it read only.
 *   2. Connected (rows written the way the worker writes them; no QuickBooks company is reachable
 *      from a test run): the status, the counts, a record that did not go with QuickBooks' words and
 *      Send again, a change made in QuickBooks with both versions and both choices, a record made in
 *      QuickBooks with Bring into Ledger and Ignore, the totals check per month, the invoice chip,
 *      Home's Needs you, and the close step linking here. Light and dark, 1440 and 390 wide.
 */
import { expect, test } from './support/test';
import { one, query, resetToSeed } from './support/db';
import { expectNoPageScroll, resetShots, shot, signedIn } from './support/flow';

const ORG = `(select id from core.organization where slug = 'kitstak')`;

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

test('Accounting tool: not connected, then every state a person acts on', async ({ browser }, info) => {
  const context = await signedIn(browser, info, 'admin@kitstak.io');
  const page = await context.newPage();
  try {
    // 1. Not connected.
    await page.goto('/settings/accounting');
    await expect(page.getByRole('heading', { level: 1, name: 'Accounting tool' })).toBeVisible();
    await expect(page.getByTestId('sync-signin-note')).toContainText(
      'Connecting needs someone from your shop to sign in to QuickBooks.',
    );
    await expect(page.getByTestId('sync-signin-note')).toContainText('Ledger never sees the password');
    await expect(page.getByText('What goes to QuickBooks')).toBeVisible();
    await expect(page.getByText('Bank matches and reconciliations')).toBeVisible();
    const ready = await page.getByTestId('sync-connect').count();
    if (ready === 0)
      await expect(page.getByTestId('sync-server-not-ready')).toContainText('Whoever runs KitStak adds');
    await shot(page, info, 'not-connected');
    await expectNoPageScroll(page);

    // 2. Connected, the way the worker leaves things.
    const last = (
      await one<{ month: string }>(
        `select to_char(date_trunc('month', now()) - interval '1 month', 'YYYY-MM') as month`,
      )
    ).month;
    const owner = (
      await one<{ id: string }>(`select u.id from core."user" u where u.email = 'admin@kitstak.io'`)
    ).id;
    await query(
      `insert into ledger.sync_connections (org_id, provider, realm_id, company_name, status, start_date, tax_mode, mapped_at, connected_by, last_ok_at, cdc_checked_at)
       values (${ORG}, 'qbo', '9130350000000001', 'Harbor Books Sandbox', 'connected', $1::date, 'item_liability', now(), $2, now(), now())`,
      [`${last}-01`, owner],
    );
    const sent = await query<{ id: string; number: string }>(
      `select id, number from ledger.invoices where org_id = ${ORG} and status in ('sent', 'partially_paid') order by number limit 2`,
    );
    const bill = await one<{ id: string; number: string }>(
      `select id, number from ledger.bills where org_id = ${ORG} and status = 'approved' order by number limit 1`,
    );
    await query(
      `insert into ledger.sync_objects (org_id, provider, local_type, local_id, remote_type, remote_id, remote_sync_token, status, label, doc_date, last_pushed_at, local_version, pushed_hash, remote_hash)
       values (${ORG}, 'qbo', 'invoice', $1, 'Invoice', '130', '0', 'synced', $2, $5::date, now(), 1, 'h', 'h'),
              (${ORG}, 'qbo', 'invoice', $3, 'Invoice', '131', '0', 'conflict', $4, $5::date, now(), 1, 'h', 'h')`,
      [sent[0]!.id, sent[0]!.number, sent[1]!.id, sent[1]!.number, `${last}-10`],
    );
    await query(
      `insert into ledger.sync_queue (org_id, provider, local_type, local_id, op, doc_date, attempts, parked_at, last_error)
       values (${ORG}, 'qbo', 'bill', $1, 'upsert', $2::date, 8, now(), 'QuickBooks says the books are closed there. Ask your accountant to open it, or change the date in Ledger to an open month.')`,
      [bill.id, `${last}-12`],
    );
    await query(
      `insert into ledger.remote_changes (org_id, provider, remote_type, remote_id, kind, payload, local_type, local_id, label, doc_date, amount_cents, remote_sync_token)
       values (${ORG}, 'qbo', 'Invoice', '131', 'changed_in_remote', $1::jsonb, 'invoice', $2, $3, $4::date, 99900, '3'),
              (${ORG}, 'qbo', 'Bill', '777', 'made_in_remote', $5::jsonb, null, null, 'Bill X-9, Ridgeway', $4::date, 1200, '0')`,
      [
        JSON.stringify({
          Id: '131',
          SyncToken: '3',
          TxnDate: `${last}-10`,
          DocNumber: sent[1]!.number,
          CustomerRef: { value: '58', name: 'Changed in QuickBooks' },
          TotalAmt: 999,
          Line: [
            {
              DetailType: 'SalesItemLineDetail',
              Amount: 999,
              Description: 'Changed there',
              SalesItemLineDetail: { ItemRef: { value: '21' } },
            },
          ],
        }),
        sent[1]!.id,
        sent[1]!.number,
        `${last}-11`,
        JSON.stringify({ Id: '777', TxnDate: `${last}-11`, DocNumber: 'X-9', TotalAmt: 12 }),
      ],
    );
    await page.goto('/settings/accounting');
    await expect(page.getByTestId('sync-company')).toHaveText('Harbor Books Sandbox');
    await expect(page.getByTestId('sync-count-parked')).toContainText('1');
    await expect(page.getByTestId('sync-count-conflicts')).toContainText('1');
    await expect(page.getByTestId('sync-count-made')).toContainText('1');
    await expect(page.getByTestId('sync-problems')).toContainText(
      'QuickBooks says the books are closed there',
    );
    await expect(page.getByTestId('sync-problems')).toContainText('Stopped after 8 tries.');
    await expect(page.getByTestId('conflict-ledger')).toContainText('In Ledger');
    await expect(page.getByTestId('conflict-remote')).toContainText('$999.00');
    await expect(page.getByTestId('conflict-remote')).toContainText('Changed in QuickBooks');
    await expect(page.getByTestId('parity-months')).toBeVisible();
    await shot(page, info, 'connected-with-problems');
    await expectNoPageScroll(page);

    // Send again unparks the bill.
    await page.getByTestId('sync-send-again').click();
    await expect(page.getByTestId('sync-no-problems')).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await one<{ n: number }>(
              `select count(*)::int as n from ledger.sync_queue where org_id = ${ORG} and parked_at is null and local_id = $1`,
              [bill.id],
            )
          ).n,
      )
      .toBe(1);

    // Ignore the record made in QuickBooks.
    await page.getByTestId('made-ignore').click();
    await expect(page.getByTestId('sync-made')).toHaveCount(0);

    // Keep QuickBooks for the changed invoice: it is listed and logged.
    await page.getByTestId('conflict-keep-remote').click();
    await page.getByRole('dialog').getByRole('textbox').fill('Our accountant changed it there');
    await page.getByTestId('conflict-keep-confirm').click();
    await expect(page.getByTestId('sync-stopped')).toContainText('Our accountant changed it there');
    await shot(page, info, 'decided');

    // The invoice shows where it stands in QuickBooks.
    await page.goto(`/invoices/${encodeURIComponent(sent[0]!.number)}`);
    await expect(page.getByTestId('sync-chip')).toContainText('In QuickBooks');
    await page.goto(`/invoices/${encodeURIComponent(sent[1]!.number)}`);
    await expect(page.getByTestId('sync-chip')).toContainText('Kept as it is in QuickBooks');

    // The close step for last month links here and blocks until the totals are checked.
    await page.goto(`/close/${last}`);
    const step = page.locator('[data-testid="close-step"][data-step="sync_clear"]');
    await expect(step).toHaveAttribute('data-status', 'blocked');
    await expect(step.getByRole('link', { name: /Open Accounting tool|Check the totals/ })).toBeVisible();
    await shot(page, info, 'close-step');

    // Home: a record that did not go shows under Needs you.
    await query(
      `update ledger.sync_queue set parked_at = now(), attempts = 8, last_error = 'QuickBooks refused it' where org_id = ${ORG}`,
    );
    await page.goto('/');
    await expect(page.getByTestId('needs-you')).toContainText('did not go to QuickBooks');
    await expectNoPageScroll(page);

    // A bookkeeper sees the page but cannot change it.
    const bookkeeper = await signedIn(browser, info, 'finance@kitstak.io');
    const read = await bookkeeper.newPage();
    await read.goto('/settings/accounting');
    await expect(read.getByTestId('sync-company')).toBeVisible();
    await expect(read.getByTestId('sync-toolbar')).toHaveCount(0);
    await expect(read.getByTestId('sync-send-again')).toHaveCount(0);
    await bookkeeper.close();
  } finally {
    await context.close();
  }
});

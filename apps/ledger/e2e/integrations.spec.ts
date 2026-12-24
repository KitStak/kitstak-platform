/**
 * Phase 9 (integrations) browser flows, docs/ledger/SPEC.md 14, on the kitstak org:
 *   flow 3: on the WMS bill page the admin clicks Send to Ledger; the Ledger draft has the exact WMS
 *           amounts; mark it sent; the reloaded WMS bill page reads "On invoice INV-... · Sent".
 *   flow 4: Create invoice from Pulse's Ready to bill; the Pulse feed bills the job by exactly the
 *           invoice amount, and the WMS bill's lines never count toward a Pulse job.
 * Flow 3 drives the real WMS dev server (playwright.config.ts starts it); the localhost session
 * cookie is shared, so the Ledger owner is signed in to WMS too. Flow 4's Pulse side goes through the
 * @kitstak bridge Pulse calls (one shared Postgres).
 */
import { expect, test, type Page } from './support/test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  emitLedgerEvent,
  feedForPulse,
  getInvoiceForSource,
  type BridgeExecutor,
} from '@kitstak/ledger-bridge';
import { getReadyToBill } from '@kitstak/pulse-bridge';
import { ensurePulseWork, one, query, resetToSeed } from './support/db';
import { databaseUrl, ORG_SLUG, WMS_URL } from './support/env';
import { expectNoPageScroll, resetShots, shot } from './support/flow';

test.describe.configure({ mode: 'serial' });

let pool: Pool;
let bridge: BridgeExecutor;

test.beforeAll(() => {
  pool = new Pool({ connectionString: databaseUrl(), max: 2 });
  bridge = drizzle(pool) as unknown as BridgeExecutor;
});

test.afterAll(async () => {
  await pool?.end();
});

test.beforeEach(async () => {
  resetShots();
  await resetToSeed();
});

const ORG = `(select id from core.organization where slug = '${ORG_SLUG}')`;
/** A $425.00 fee on a Summit Trail job when Pulse shows nothing of theirs ready to bill. */
const SUMMIT_WORK_CENTS = 42_500;

async function org(): Promise<{ id: string; ownerId: string }> {
  return one<{ id: string; ownerId: string }>(
    `select o.id, u.id as "ownerId" from core.organization o join core.member m on m.organization_id = o.id join core."user" u on u.id = m.user_id
      where o.slug = $1 and lower(u.email) = 'admin@kitstak.io'`,
    [ORG_SLUG],
  );
}

async function markSent(page: Page): Promise<string> {
  await page.getByTestId('mark-sent').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Mark as sent' }).click();
  await expect(page).toHaveURL(/\/invoices\/INV-\d+$/);
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop()!);
}

/** The money as Ledger and WMS print it: $1,234.56. */
function money(cents: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cents) / 100);
}

/** The line under the WMS bill header, as one string ("On invoice INV-1042 · Sent"). */
function invoiceLine(page: Page) {
  return page.locator('p', { hasText: 'On invoice' });
}

test('flow 3: Send to Ledger on the WMS bill page makes a draft with the exact amounts, and the bill page then reads On invoice', async ({
  page,
}, info) => {
  const { id: orgId, ownerId } = await org();
  const { schema_name: schema } = await one<{ schema_name: string }>(
    `select schema_name from core.wms_tenants where org_id = ${ORG}`,
  );
  expect(schema).toMatch(/^wms[a-z0-9_]*$/);
  const bill = await one<{ id: string; bill_number: string; cents: string; lines: string }>(
    `select r.id::text, r.bill_number, round(r.total_price::numeric * 100)::bigint::text as cents,
            (select (coalesce(sum(round(coalesce(nullif(l.adjusted_price::text, '')::numeric, nullif(l.total_price::text, '')::numeric, 0), 2)), 0) * 100)::bigint::text
               from "${schema}".billing_report_lines l where l.report_id = r.id and not coalesce(l.is_detail, false)) as lines
       from "${schema}".billing_reports r join core.customers c on c.org_id = ${ORG} and c.id::text = r.client_id::text
      where r.bill_status = 'Approved' and r.calc_status = 'Successful' and c.code = 'APX'
      order by r.period_end desc, r.bill_number limit 1`,
  );
  expect(bill.lines, 'the WMS bill lines add up to its total').toBe(bill.cents);
  const ref = `wms:bill:${bill.id}`;
  const live = () =>
    query<{ id: string; status: string }>(
      `select id::text, status from ledger.invoices where org_id = ${ORG} and source = 'wms' and source_ref = $1 and deleted_at is null and status <> 'void'`,
      [ref],
    );

  // The seed drafts every approved bill. The bookkeeper deletes this bill's draft in Ledger, so the
  // bill is on no invoice and WMS offers Send to Ledger again.
  const [seeded] = await live();
  if (seeded) {
    expect(seeded.status).toBe('draft');
    await page.goto(`/invoices/${seeded.id}`);
    await page.getByRole('button', { name: 'Delete draft' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete draft' }).click();
    await expect.poll(async () => (await live()).length).toBe(0);
  }

  // WMS: the admin opens the approved bill and clicks Send to Ledger.
  const wmsBill = `${WMS_URL}/billing/reports/${bill.id}`;
  await page.goto(wmsBill);
  await expect(page.getByRole('heading', { name: `Bill ${bill.bill_number}` })).toBeVisible();
  const send = page.getByRole('button', { name: 'Send to Ledger' });
  await expect(send).toBeEnabled();
  await expect(invoiceLine(page)).toHaveCount(0);
  await expectNoPageScroll(page);
  await shot(page, info, 'wms-bill-approved');
  await send.click();
  await expect(page.getByText('Sent to Ledger', { exact: true })).toBeVisible();
  await shot(page, info, 'wms-sent-to-ledger');

  // Ledger takes the note in when someone who writes invoices opens the list: one draft, at the
  // bill's exact amounts.
  await page.goto('/invoices');
  await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible();
  await expect.poll(async () => (await live()).length, { timeout: 60_000 }).toBe(1);
  const draft = await one<{ id: string; status: string; subtotal: string; total: string; line_sum: string }>(
    `select i.id::text, i.status, i.subtotal_cents::text as subtotal, i.total_cents::text as total,
            (select coalesce(sum(amount_cents), 0)::text from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id) as line_sum
       from ledger.invoices i where i.org_id = ${ORG} and i.source = 'wms' and i.source_ref = $1 and i.deleted_at is null`,
    [ref],
  );
  expect(draft.status).toBe('draft');
  expect(draft.subtotal).toBe(bill.cents);
  expect(draft.total).toBe(bill.cents);
  expect(draft.line_sum).toBe(bill.cents);
  await page.goto('/invoices?tab=drafts');
  await expect(
    page
      .getByRole('table', { name: 'Invoices' })
      .getByRole('row')
      .filter({ hasText: 'Apex Threads Co.' })
      .filter({ hasText: money(bill.cents) }),
  ).not.toHaveCount(0);
  await shot(page, info, 'ledger-drafts-with-wms-draft');
  await page.goto(`/invoices/${draft.id}`);
  await expect(page.getByTestId('mark-sent')).toBeVisible();
  await expect(page.getByText(money(bill.cents)).first()).toBeVisible();
  await expectNoPageScroll(page);
  await shot(page, info, 'draft-from-wms-bill');

  // The draft is dated at the bill's period end. When that month is closed, Ledger says so and the
  // bookkeeper dates it today instead; the amounts stay the WMS amounts.
  const closed = await one<{ closed: boolean }>(
    `select exists (select 1 from ledger.periods p join ledger.invoices i on i.org_id = p.org_id where i.id = $1 and p.status = 'closed' and p.period_month = date_trunc('month', i.issue_date)::date) as closed`,
    [draft.id],
  );
  if (closed.closed) {
    await page.getByRole('button', { name: 'Invoice date' }).click();
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    // The WMS due date came from the old period; clear it so the terms set it from today.
    await page.getByRole('button', { name: 'Clear date' }).nth(1).click();
    await expect(page.getByRole('button', { name: 'Due date' })).toContainText('From the terms');
    await page.getByTestId('save-draft').click();
    await expect(page.getByText('Draft saved')).toBeVisible();
    // On a phone the note sits over the action bar until it fades (a resting pointer keeps it up).
    await page.mouse.move(0, 0);
    await expect(page.getByText('Draft saved')).toBeHidden({ timeout: 15_000 });
  }

  const number = await markSent(page);
  await shot(page, info, 'wms-invoice-sent');
  const sent = await one<{ status: string; total: string }>(
    `select status, total_cents::text as total from ledger.invoices where org_id = ${ORG} and number = $1`,
    [number],
  );
  expect(sent).toEqual({ status: 'sent', total: bill.cents });

  // WMS: reload the bill page; it reads "On invoice INV-... · Sent" and no longer offers Send.
  await page.goto(wmsBill);
  await expect(page.getByRole('heading', { name: `Bill ${bill.bill_number}` })).toBeVisible();
  await expect(invoiceLine(page)).toHaveText(new RegExp(`On invoice\\s+${number}\\s+·\\s+Sent`));
  await expect(page.getByRole('button', { name: 'Send to Ledger' })).toBeDisabled();
  await expectNoPageScroll(page);
  await shot(page, info, 'wms-bill-on-invoice');
  const onInvoice = await getInvoiceForSource(
    bridge,
    { orgId, userId: ownerId },
    { type: 'wms_bill', id: bill.id },
  );
  expect(onInvoice).toMatchObject({ number, status: 'sent' });

  // A second send of the same bill makes no second invoice.
  await emitLedgerEvent(bridge, {
    orgId,
    kind: 'wms_bill_sent',
    targetId: bill.id,
    payload: { billNumber: bill.bill_number },
  });
  await page.goto('/invoices');
  await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible();
  expect((await live()).length).toBe(1);
});

test('flow 4: Ready to bill from Pulse; the job is billed by exactly the invoice, with no WMS double count', async ({
  page,
}, info) => {
  const { id: orgId } = await org();
  const summit = await one<{ id: string }>(
    `select id::text from core.customers where org_id = ${ORG} and code = 'SMT'`,
  );
  // Its own unbilled Pulse work for Summit Trail: the seed may have billed every Summit Trail job already.
  ensurePulseWork('SMT', SUMMIT_WORK_CENTS);
  const ready = (await getReadyToBill(bridge, orgId, { coreCustomerId: summit.id })) ?? [];
  const jobs = ready.filter((row) => row.billsThroughProgram === null);
  expect(jobs.length, 'Summit Trail has Pulse work ready to bill').toBeGreaterThan(0);
  const expected = jobs.reduce((sum, row) => sum + BigInt(row.notBilledCents), BigInt(0));

  await page.goto(`/invoices/new?from=pulse&customer=${summit.id}`);
  await expect(page.getByRole('heading', { name: 'Invoice from Pulse' })).toBeVisible();
  await expectNoPageScroll(page);
  await shot(page, info, 'ready-to-bill');
  await page.getByRole('button', { name: /^Draft invoice for / }).click();
  await expect(page).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
  const draftId = new URL(page.url()).pathname.split('/').pop()!;
  const draft = await one<{ source: string; total: string; jobs: string[] }>(
    `select i.source, i.total_cents::text as total, array(select distinct l.pulse_job_id::text from ledger.invoice_lines l where l.org_id = i.org_id and l.invoice_id = i.id and l.pulse_job_id is not null) as jobs
       from ledger.invoices i where i.id = $1`,
    [draftId],
  );
  expect(draft.source).toBe('pulse');
  expect(BigInt(draft.total)).toBe(expected);
  expect([...draft.jobs].sort()).toEqual(jobs.map((row) => row.jobId).sort());
  await shot(page, info, 'draft-from-pulse');

  const number = await markSent(page);
  await shot(page, info, 'pulse-invoice-sent');
  const sent = await one<{ id: string; issue_date: string }>(
    `select id::text, issue_date::text from ledger.invoices where org_id = ${ORG} and number = $1`,
    [number],
  );

  // A WMS bill for the same customer, sent too: its lines carry no job, so Pulse never counts them twice.
  const wmsBill = await query<{ id: string }>(
    `select r.id::text from "${(await one<{ s: string }>(`select schema_name as s from core.wms_tenants where org_id = ${ORG}`)).s}".billing_reports r
      join core.customers c on c.org_id = ${ORG} and c.id::text = r.client_id::text where r.bill_status = 'Approved' and r.calc_status = 'Successful' limit 1`,
  );
  if (wmsBill[0]) {
    await emitLedgerEvent(bridge, { orgId, kind: 'wms_bill_sent', targetId: wmsBill[0].id });
    await page.goto('/invoices');
  }

  // What Pulse reads as billed: revenue rows of Ledger's feed, per job.
  const feed = (await feedForPulse(bridge, orgId, { from: sent.issue_date, to: sent.issue_date })) ?? [];
  const jobIds = new Set(jobs.map((row) => row.jobId));
  const billedNow = feed
    .filter((row) => row.kind === 'revenue' && row.jobId !== null && jobIds.has(row.jobId))
    .reduce((sum, row) => sum + BigInt(row.amountCents), BigInt(0));
  expect(billedNow).toBe(expected);
  const wmsRows = feed.filter((row) => row.serviceLabel !== null);
  expect(
    wmsRows.every((row) => row.jobId === null),
    'WMS bill lines are never billed to a Pulse job',
  ).toBe(true);

  // Pulse refreshes its billed from that feed on its next request: the change note is waiting for it.
  const note = await one<{ n: number }>(
    `select count(*)::int as n from core.event_outbox e join core.event_deliveries d on d.org_id = e.org_id and d.event_id = e.id
      where e.org_id = ${ORG} and e.source = 'ledger' and e.kind = 'ledger_document.changed.v1' and e.entity_id = $1
        and d.consumer = 'pulse' and d.processed_at is null and d.parked_at is null`,
    [sent.id],
  );
  expect(note.n, 'Pulse is told the invoice changed').toBeGreaterThanOrEqual(1);
  await page.goto(`/invoices/${encodeURIComponent(number)}`);
  await expectNoPageScroll(page);
  await shot(page, info, 'pulse-invoice-page');
});

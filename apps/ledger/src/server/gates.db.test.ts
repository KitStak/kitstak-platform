/**
 * The server side gates of Ledger, proved through the real route handlers, server actions and page
 * helper on the real database with the guard on. The session is stubbed to one person of a
 * throwaway org; the plan is real: rows in `core.entitlements` with the allow all switch off.
 *
 * Proves three compliance requirements:
 *   - DYN-18 "Data tables": a list read follows the person's right and row scope on the server.
 *     The invoice list is refused without `money:read`, never shows another workspace, and the
 *     bills list of an approver holds only the bills sent to them.
 *   - DYN-21 "Operational workflows": a workflow step (send or void an invoice, approve or pay a
 *     bill, close a month) is refused without its right, on a view only plan, and from a state
 *     that does not allow it. Every refused step leaves the books as they were.
 *   - DYN-23 "Reports": a report file follows the right (`export:run`) and the plan. A download
 *     is a read, so it works in view only and is locked when Ledger is not in the plan.
 *
 * The plan gate lives only in the wrappers (`runAction`, `apiRoute`, `apiCsvRoute`, `ledgerPage`),
 * so every case here goes through one of them, never straight to the domain.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import type { InvoiceInput } from '@/server/domain/invoices';
import type { BillInput } from '@/server/domain/bills';
import type { LedgerContext } from '@/server/session';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const session = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => session.current,
  requireActionContext: async () => session.current,
  getApiContext: async () => session.current,
}));
// The test has no Next request lifecycle. The plan, permission, domain and posting checks are real.
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: () => undefined,
}));

const { dbGuardStatus } = await import('@/server/db/system');
const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

const B = (n: number) => BigInt(n);
const today = todayInZone('UTC');
const THIS_MONTH = today.slice(0, 7);
const LAST_MONTH = addMonths(THIS_MONTH, -1);

type Role = 'bookkeeper' | 'approver' | 'viewer' | 'submitter' | 'none';
type Plan = 'full' | 'view_only' | 'missing';
type Failed = { ok: false; error: { code: string; message: string } };

interface World {
  org: TestOrg;
  owner: DomainContext;
  roles: Record<Role, DomainContext>;
  account: Record<string, string>;
  customer: string;
  vendor: string;
}

it.runIf(!ready && process.env.CI === 'true')('needs a database in CI', () => {
  throw new Error('gates.db.test.ts needs DATABASE_URL and a migrated ledger schema in CI.');
});

describe.skipIf(!ready)('Ledger gates on reads, workflow steps and report files', () => {
  let w: World;
  let other: World;
  let invoiceActions: typeof import('@/server/actions/invoices');
  let billActions: typeof import('@/server/actions/bills');
  let closeActions: typeof import('@/server/actions/close');
  let invoicesRoute: typeof import('@/app/api/v1/invoices/route');
  let reportsRoute: typeof import('@/app/api/v1/reports/[file]/route');
  let page: typeof import('@/server/page');
  let billReads: typeof import('@/server/domain/bill-reads');
  let invoices: typeof import('@/server/domain/invoices');
  let invoicePosting: typeof import('@/server/domain/invoice-posting');
  let bills: typeof import('@/server/domain/bills');

  async function makeWorld(label: string, code: string): Promise<World> {
    const { ensureLedgerSetup } = await import('@/server/domain/setup');
    const { createCustomer } = await import('@/server/domain/customers');
    const { createVendor } = await import('@/server/domain/vendors');
    const org = await createTestOrg(label);
    const owner = await org.member('owner', `${code} Owner`);
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    const roles = {} as Record<Role, DomainContext>;
    for (const role of ['bookkeeper', 'approver', 'viewer', 'submitter'] as const) {
      const ctx = await org.member('member', `${code} ${role}`);
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        ctx.userId,
        role,
      ]);
      roles[role] = ctx;
    }
    // A member of the workspace with no Ledger role at all.
    roles.none = await org.member('member', `${code} no role`);
    const account: Record<string, string> = {};
    for (const row of await org.query<{ id: string; number: string }>(
      'select id, number from ledger.accounts where org_id = $1',
      [org.orgId],
    ))
      account[row.number] = row.id;
    const customer = await createCustomer(owner, {
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
      code,
      name: `${code} Gate Roasters`,
      billingEmails: [`ap@${code.toLowerCase()}.example`],
    });
    const vendor = await createVendor(owner, {
      name: `${code} Gate Packaging`,
      kinds: ['supplier'],
      email: null,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: account['5200']!,
      tracks1099: false,
      w9OnFile: false,
    });
    return { org, owner, roles, account, customer, vendor };
  }

  const invoiceInput = (world: World, price = '1000.00'): InvoiceInput => ({
    customerId: world.customer,
    issueDate: today,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: null,
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Kitting',
        quantity: '1',
        unitPrice: price,
        accountId: world.account['4000']!,
        taxRateId: null,
        serviceDate: null,
      },
    ],
  });

  const billInput = (world: World, cents: number): BillInput => ({
    kind: 'bill',
    vendorId: world.vendor,
    vendorRef: null,
    billDate: today,
    dueDate: null,
    termsId: null,
    memo: null,
    lines: [
      {
        description: 'Boxes',
        accountId: world.account['5200']!,
        quantity: null,
        unitPrice: null,
        amountCents: B(cents),
      },
    ],
  });

  /** A bill sent for approval to one person, entered by the bookkeeper. Each amount is used once (the look alike check). */
  const billWaitingFor = async (approver: DomainContext, cents: number) =>
    bills.createBill(w.roles.bookkeeper, billInput(w, cents), { submit: { approverId: approver.userId } });

  /** Every later request comes from this person, in their own workspace. */
  function signIn(world: World, person: DomainContext): void {
    const summary = {
      id: world.org.orgId,
      name: `Test ${world.org.slug}`,
      slug: world.org.slug,
      logo: null,
      role: person.orgRole,
      roleString: person.orgRole,
    };
    session.current = {
      session: {},
      user: { id: person.userId, name: person.userName, email: 'gates@ledger-test.example', image: null },
      org: summary,
      orgRole: person.orgRole,
      orgs: [summary],
    } as unknown as LedgerContext;
  }

  /** The workspace's real plan row for Ledger. View only is a plan that ended a minute ago. */
  async function setPlan(world: World, plan: Plan): Promise<void> {
    await world.org.query(`delete from core.entitlements where org_id = $1 and module = 'ledger'`, [
      world.org.orgId,
    ]);
    if (plan === 'missing') return;
    await world.org.query(
      plan === 'full'
        ? `insert into core.entitlements (org_id, module, status, source) values ($1, 'ledger', 'active', 'manual')`
        : `insert into core.entitlements (org_id, module, status, source, current_period_end)
             values ($1, 'ledger', 'canceled', 'stripe', now() - interval '1 minute')`,
      [world.org.orgId],
    );
  }

  const route = { params: Promise.resolve({}) };
  const listInvoices = (tab = 'all') =>
    invoicesRoute.GET(new Request(`http://localhost:3700/api/v1/invoices?tab=${tab}`), route);
  const report = (file: string) =>
    reportsRoute.GET(new Request(`http://localhost:3700/api/v1/reports/${file}`), {
      params: Promise.resolve({ file }),
    });
  const errorOf = async (response: Response) =>
    ((await response.json()) as { error: { code: string; message: string } }).error;

  const invoiceRow = async (id: string) =>
    (
      await w.org.query<{ status: string; number: string | null }>(
        'select status, number from ledger.invoices where id = $1',
        [id],
      )
    )[0]!;
  const billRow = async (id: string) =>
    (
      await w.org.query<{ status: string; paid: string }>(
        'select status, paid_cents::text as paid from ledger.bills where id = $1',
        [id],
      )
    )[0]!;
  /** What a refused step must leave alone: the journal, the payments out and the closed months. */
  const books = async () =>
    (
      await w.org.query<{ entries: number; bill_payments: number; closed: number }>(
        `select (select count(*)::int from ledger.journal_entries where org_id = $1) as entries,
                (select count(*)::int from ledger.bill_payments where org_id = $1) as bill_payments,
                (select count(*)::int from ledger.periods where org_id = $1 and status = 'closed') as closed`,
        [w.org.orgId],
      )
    )[0]!;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    w = await makeWorld('gates', 'GATE');
    other = await makeWorld('gates-other', 'OTHR');
    invoiceActions = await import('@/server/actions/invoices');
    billActions = await import('@/server/actions/bills');
    closeActions = await import('@/server/actions/close');
    invoicesRoute = await import('@/app/api/v1/invoices/route');
    reportsRoute = await import('@/app/api/v1/reports/[file]/route');
    page = await import('@/server/page');
    billReads = await import('@/server/domain/bill-reads');
    invoices = await import('@/server/domain/invoices');
    invoicePosting = await import('@/server/domain/invoice-posting');
    bills = await import('@/server/domain/bills');
    // From here on the plan is the real one: only the rows in core.entitlements open Ledger.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    await setPlan(w, 'full');
    await setPlan(other, 'full');
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await w?.org.destroy();
    await other?.org.destroy();
  });

  it('DYN-18 the invoice list is refused without the money right and never shows another workspace', async () => {
    const draft = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w));
    const sent = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, '250.00'));
    await invoicePosting.sendInvoice(w.roles.bookkeeper, sent, { email: false });
    const theirs = await invoices.createInvoiceDraft(other.owner, 'invoice', invoiceInput(other, '777.00'));
    await invoicePosting.sendInvoice(other.owner, theirs, { email: false });

    // A submitter, an approver and a person with no Ledger role hold no `money:read`.
    for (const role of ['submitter', 'approver', 'none'] as const) {
      signIn(w, w.roles[role]);
      const refused = await listInvoices();
      expect(refused.status).toBe(403);
      const body = JSON.stringify(await refused.json());
      expect(body).toContain('FORBIDDEN');
      expect(body).not.toContain('Gate Roasters');
    }

    signIn(w, w.roles.viewer);
    const listed = await listInvoices();
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { data: { rows: { id: string; customer_name?: string }[] } };
    expect(body.data.rows.map((row) => row.id).sort()).toEqual([draft, sent].sort());
    expect(JSON.stringify(body)).not.toContain(theirs);
    expect(JSON.stringify(body)).not.toContain('OTHR');

    // The other workspace sees its own invoice and none of these.
    signIn(other, other.owner);
    const otherList = (await (await listInvoices()).json()) as { data: { rows: { id: string }[] } };
    expect(otherList.data.rows.map((row) => row.id)).toEqual([theirs]);
  });

  it('DYN-18 the bills list of an approver holds only the bills sent to them', async () => {
    const forApprover = await billWaitingFor(w.roles.approver, 40000);
    const forOwner = await billWaitingFor(w.owner, 55000);
    const draft = await bills.createBill(w.roles.bookkeeper, billInput(w, 1200));

    // The Bills page reads through the page gate, then the list with the person it resolved.
    signIn(w, w.roles.approver);
    const asApprover = await page.ledgerPage('/bills', 'bills');
    expect(asApprover).toMatchObject({ locked: false, blocked: false });
    const queue = await billReads.listBills(asApprover.ctx, { tab: 'all' });
    expect(queue.seesAll).toBe(false);
    expect(queue.rows.map((row) => row.id)).toEqual([forApprover.id]);
    expect(queue.counts.all).toBe(1);

    signIn(w, w.roles.viewer);
    const asViewer = await page.ledgerPage('/bills', 'bills');
    const all = await billReads.listBills(asViewer.ctx, { tab: 'all' });
    expect(all.seesAll).toBe(true);
    expect(all.rows.map((row) => row.id).sort()).toEqual([forApprover.id, forOwner.id, draft.id].sort());

    // A submitter does not get the page, and the list refuses them on its own.
    signIn(w, w.roles.submitter);
    const asSubmitter = await page.ledgerPage('/bills', 'bills');
    expect(asSubmitter.blocked).toBe(true);
    await expect(billReads.listBills(asSubmitter.ctx, { tab: 'all' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('DYN-21 sending an invoice is refused without the right and the draft stays a draft', async () => {
    const id = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w));
    const before = await books();
    for (const role of ['viewer', 'approver', 'submitter', 'none'] as const) {
      signIn(w, w.roles[role]);
      const result = (await invoiceActions.sendInvoiceAction({ id, email: false })) as Failed;
      expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(await invoiceRow(id)).toEqual({ status: 'draft', number: null });
    expect(await books()).toEqual(before);
  });

  it('DYN-21 on a view only plan an invoice is not sent or voided, and the list still reads', async () => {
    const draft = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w));
    const sent = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, '90.00'));
    await invoicePosting.sendInvoice(w.roles.bookkeeper, sent, { email: false });
    const sentBefore = await invoiceRow(sent);
    const before = await books();
    signIn(w, w.roles.bookkeeper);
    await setPlan(w, 'view_only');
    try {
      expect(await invoiceActions.sendInvoiceAction({ id: draft, email: false })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
      expect(await invoiceActions.voidInvoiceAction({ id: sent, reason: 'Entered twice' })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
      expect(await invoiceRow(draft)).toEqual({ status: 'draft', number: null });
      expect(await invoiceRow(sent)).toEqual(sentBefore);
      expect(await books()).toEqual(before);

      // Reading is still allowed: the same person lists the invoices.
      const listed = await listInvoices();
      expect(listed.status).toBe(200);
      const body = (await listed.json()) as { data: { rows: { id: string }[] } };
      expect(body.data.rows.map((row) => row.id)).toEqual(expect.arrayContaining([draft, sent]));
    } finally {
      await setPlan(w, 'full');
    }
    // With the plan back the same step goes through.
    const result = await invoiceActions.sendInvoiceAction({ id: draft, email: false });
    expect(result).toMatchObject({ ok: true, data: { number: expect.any(String), emailed: false } });
    expect((await invoiceRow(draft)).status).toBe('sent');
  });

  it('DYN-21 an invoice is sent once, and a draft is not voided', async () => {
    signIn(w, w.roles.bookkeeper);
    const id = await invoices.createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w));

    const voidDraft = (await invoiceActions.voidInvoiceAction({ id, reason: 'Entered twice' })) as Failed;
    expect(voidDraft).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(voidDraft.error.message).toBe('A draft is deleted, not voided.');
    expect(await invoiceRow(id)).toEqual({ status: 'draft', number: null });

    expect(await invoiceActions.sendInvoiceAction({ id, email: false })).toMatchObject({ ok: true });
    const sent = await invoiceRow(id);
    expect(sent.status).toBe('sent');
    expect(sent.number).toBeTruthy();
    const before = await books();

    const again = (await invoiceActions.sendInvoiceAction({ id, email: false })) as Failed;
    expect(again).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(again.error.message).toContain(`already sent as ${sent.number}`);
    expect(await invoiceRow(id)).toEqual(sent);
    expect(await books()).toEqual(before);
  });

  it('DYN-21 approving a bill is refused without the right and on a view only plan', async () => {
    const bill = await billWaitingFor(w.roles.approver, 41500);
    const before = await books();

    // A viewer sees the bill but holds no `bill:approve`; a submitter holds nothing on bills.
    for (const role of ['viewer', 'submitter', 'none'] as const) {
      signIn(w, w.roles[role]);
      expect(await billActions.approveBillAction({ id: bill.id })).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
    }

    // The right person, on a plan that ended.
    signIn(w, w.roles.approver);
    await setPlan(w, 'view_only');
    try {
      expect(await billActions.approveBillAction({ id: bill.id })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
    } finally {
      await setPlan(w, 'full');
    }
    expect((await billRow(bill.id)).status).toBe('draft');
    expect(await books()).toEqual(before);
  });

  it('DYN-21 a bill is approved once, and is not paid before it is approved', async () => {
    const bill = await billWaitingFor(w.roles.approver, 42750);
    const payment = {
      vendorId: w.vendor,
      paidOn: today,
      accountId: w.account['1000']!,
      method: 'check' as const,
      applications: [{ billId: bill.id, amount: '100.00' }],
    };
    const before = await books();

    signIn(w, w.roles.bookkeeper);
    const early = (await billActions.recordBillPaymentAction(payment)) as Failed;
    expect(early).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(early.error.message).toContain('is not waiting to be paid');
    expect(await billRow(bill.id)).toEqual({ status: 'draft', paid: '0' });
    expect(await books()).toEqual(before);

    signIn(w, w.roles.approver);
    expect(await billActions.approveBillAction({ id: bill.id })).toMatchObject({
      ok: true,
      data: { entryNumber: expect.any(String) },
    });
    expect((await billRow(bill.id)).status).toBe('approved');
    const approved = await books();
    expect(approved.entries).toBe(before.entries + 1);

    const again = (await billActions.approveBillAction({ id: bill.id })) as Failed;
    expect(again).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(again.error.message).toContain('is already approved.');
    expect(await books()).toEqual(approved);

    // An approver approves and never pays: the pay step needs `bill:pay`.
    expect(await billActions.recordBillPaymentAction(payment)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(await billRow(bill.id)).toEqual({ status: 'approved', paid: '0' });
    expect(await books()).toEqual(approved);
  });

  it('DYN-21 closing a month is refused without the right, on a view only plan and before it ends', async () => {
    const before = await books();
    expect(before.closed).toBe(0);

    // Only an owner or an admin closes: the bookkeeper and the viewer hold no `period:close`.
    for (const role of ['bookkeeper', 'viewer'] as const) {
      signIn(w, w.roles[role]);
      expect(await closeActions.closeMonthAction({ month: LAST_MONTH })).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
    }

    signIn(w, w.owner);
    await setPlan(w, 'view_only');
    try {
      expect(await closeActions.closeMonthAction({ month: LAST_MONTH })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
    } finally {
      await setPlan(w, 'full');
    }

    // On the full plan the owner still cannot close a month that is not over.
    const early = (await closeActions.closeMonthAction({ month: THIS_MONTH })) as Failed;
    expect(early).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(early.error.message).toContain('has not ended yet');
    expect(await books()).toEqual(before);
  });

  it('DYN-23 a report file is refused without the export right and served with it', async () => {
    for (const role of ['approver', 'submitter', 'none'] as const) {
      signIn(w, w.roles[role]);
      for (const file of ['trial-balance.csv', 'profit-and-loss.csv']) {
        const refused = await report(file);
        expect(refused.status).toBe(403);
        expect(refused.headers.get('content-type')).toContain('application/json');
        expect((await errorOf(refused)).code).toBe('FORBIDDEN');
      }
    }

    signIn(w, w.roles.viewer);
    const served = await report('trial-balance.csv');
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toContain('text/csv');
    expect(served.headers.get('content-disposition')).toContain('attachment');
    const csv = await served.text();
    expect(csv).toContain('account_number,account_name,type,debit,credit');
    expect(csv).toContain('Total');
    const profit = await report('profit-and-loss.csv');
    expect(profit.status).toBe(200);
    expect(profit.headers.get('content-type')).toContain('text/csv');

    const unknown = await report('no-such-report.csv');
    expect(unknown.status).toBe(404);
  });

  it('DYN-23 a report file is served in view only and locked when Ledger is not in the plan', async () => {
    signIn(w, w.roles.viewer);
    try {
      await setPlan(w, 'view_only');
      const served = await report('trial-balance.csv');
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type')).toContain('text/csv');
      expect(await served.text()).toContain('account_number,account_name,type,debit,credit');
      // View only does not widen anyone's rights.
      signIn(w, w.roles.approver);
      expect((await report('trial-balance.csv')).status).toBe(403);

      await setPlan(w, 'missing');
      for (const role of ['viewer', 'bookkeeper'] as const) {
        signIn(w, w.roles[role]);
        for (const file of ['trial-balance.csv', 'profit-and-loss.csv']) {
          const locked = await report(file);
          expect(locked.status).toBe(402);
          const body = await locked.text();
          expect(JSON.parse(body)).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
          expect(body).not.toContain('account_number');
        }
      }
      // The same lock holds for the list read and for a step.
      signIn(w, w.owner);
      const list = await listInvoices();
      expect(list.status).toBe(402);
      expect((await errorOf(list)).code).toBe('NOT_ENTITLED');
      expect(await closeActions.closeMonthAction({ month: LAST_MONTH })).toMatchObject({
        ok: false,
        error: { code: 'NOT_ENTITLED' },
      });
      expect((await page.ledgerPage('/bills', 'bills')).locked).toBe(true);
    } finally {
      await setPlan(w, 'full');
    }
    signIn(w, w.roles.viewer);
    expect((await report('trial-balance.csv')).status).toBe(200);
  });
});

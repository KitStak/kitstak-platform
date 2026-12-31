/**
 * Phase 8, QuickBooks Online sync, on the real database with the guard on, against the QuickBooks
 * test company in `src/test/qbo-sandbox.ts` through the real `QboProvider` (docs/ledger/SPEC.md 8,
 * 13 "8. QuickBooks Online sync", 14 "Sync tests"):
 *   - connect (signed state, nonce, sealed tokens), the mapping wizard, the start date;
 *   - the outbox rides in the posting transaction (a refused post queues nothing; opening entries
 *     are never queued);
 *   - every document type created, updated and voided once (each keeps its QuickBooks Id and its
 *     SyncToken moves); an unchanged record is not sent again;
 *   - a forced timeout after the write landed is retried without a duplicate;
 *   - the webhook (signature checked) and the change feed turn a change made in QuickBooks into a
 *     conflict; a stale SyncToken refetches and only conflicts when owned fields differ; both
 *     choices; a record made in QuickBooks is brought in (nothing is sent back) or ignored;
 *   - 8 failures park a row in plain words and block the close step; Send again unparks;
 *   - re sync of a month creates only what is missing; the lease keeps two workers apart;
 *   - disconnect keeps the mappings, reconnecting the same company resumes, another company waits
 *     for the owner to type its name; a refused refresh asks for a new sign in;
 *   - the totals check passes to the cent for the seeded month and lists the accounts when they differ.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft, type InvoiceInput } from '@/server/domain/invoices';
import { applyCreditNote, editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment, refundCredit, removeApplication } from '@/server/domain/payments';
import { makeDeposit, voidDeposit } from '@/server/domain/deposits';
import { reverseWriteOff, writeOffInvoice } from '@/server/domain/collections';
import { createVendor } from '@/server/domain/vendors';
import { createBill, type BillInput } from '@/server/domain/bills';
import { applyVendorCredit, approveBill, voidBill } from '@/server/domain/bill-approval';
import { recordBillPayment, voidBillPayment } from '@/server/domain/bill-payments';
import { createExpense } from '@/server/domain/expenses';
import { approveExpense, voidExpense } from '@/server/domain/expense-approval';
import { payReimbursements, voidReimbursementPayment } from '@/server/domain/reimbursements';
import { addBankAccount } from '@/server/domain/bank-settings';
import { recordTransfer, voidTransfer } from '@/server/domain/transfers';
import { postManualEntry, reverseManualEntry } from '@/server/domain/journal';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { closeMonthView } from '@/server/domain/close';
import { isDomainError } from '@/server/errors';
import { setProviderOverride } from '@/server/sync/registry';
import { webhookSignature } from '@/server/sync/rules';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import { db } from '@/server/db';
import { withOrg } from '@/server/db/scope';
import type { LedgerRole } from '@/lib/permissions';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { QboSandbox } from '@/test/qbo-sandbox';
import { disconnect, dropPendingCompany, finishConnect, startConnect, startFresh } from './sync-connection';
import { mappingWizard, saveMapping } from './sync-mapping';
import { enqueueForEntry, enqueueSync } from './sync-outbox';
import {
  bringIntoLedger,
  ignoreRemote,
  readRemoteChanges,
  recordWebhook,
  resolveConflict,
} from './sync-remote';
import { sendAgain, sendAgainRange } from './sync-resend';
import { claimRows, runSyncWorker } from './sync-worker';
import { checkParity } from './sync-parity';
import { accountingPage, syncChipFor } from './sync-reads';
import type { DomainContext } from './_shared';

// The webhook verifier is read once by the env module, so it is set before anything reads it.
vi.stubEnv('QBO_WEBHOOK_VERIFIER', 'qbo-verifier-token-test');
const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');
const THIS_MONTH = today.slice(0, 7);
/** The seeded month everything is dated in. */
const M = addMonths(THIS_MONTH, -1);
const inM = (day: number) => `${M}-${String(day).padStart(2, '0')}`;

type Role = Exclude<LedgerRole, 'owner' | 'none'>;

interface World {
  org: TestOrg;
  owner: DomainContext;
  roles: Record<Role, DomainContext>;
  account: Record<string, string>;
  customer: string;
  vendor: string;
  savings: string;
}

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message };
    throw error;
  }
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Sync Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(
    `update ledger.settings set timezone = 'UTC', receipt_required_above_cents = 100000000 where org_id = $1`,
    [org.orgId],
  );
  const roles = {} as Record<Role, DomainContext>;
  for (const role of ['admin', 'bookkeeper', 'approver', 'viewer', 'submitter'] as const) {
    const ctx = await org.member('member', `Sync ${role}`);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      ctx.userId,
      role,
    ]);
    roles[role] = ctx;
  }
  const account: Record<string, string> = {};
  for (const row of await org.query<{ id: string; number: string }>(
    'select id, number from ledger.accounts where org_id = $1',
    [org.orgId],
  ))
    account[row.number] = row.id;
  const profile = {
    phone: null,
    billingContactName: null,
    billingAddress: null,
    termsId: null,
    defaultTaxRateId: null,
    taxExempt: false,
    exemptionNote: null,
    remindersEnabled: true,
    notes: null,
  };
  const customer = await createCustomer(owner, {
    ...profile,
    code: 'HARB',
    name: 'Harbor Roast Collective',
    billingEmails: ['ap@harbor.example'],
  });
  const vendor = await createVendor(owner, {
    name: 'Ridgeway Packaging',
    kinds: ['supplier'],
    email: 'ar@ridgeway.example',
    phone: null,
    address: null,
    notes: null,
    termsId: null,
    defaultAccountId: account['5200']!,
    tracks1099: false,
    w9OnFile: false,
  });
  const savingsId = await addBankAccount(owner, { name: 'Savings', kind: 'bank', last4: '7001' });
  const [savings] = await org.query<{ account_id: string }>(
    'select account_id from ledger.bank_accounts where id = $1',
    [savingsId],
  );
  return { org, owner, roles, account, customer, vendor, savings: savings!.account_id };
}

const invoiceInput = (w: World, date: string, price = '1000.00'): InvoiceInput => ({
  customerId: w.customer,
  issueDate: date,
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
      accountId: w.account['4000']!,
      taxRateId: null,
      serviceDate: null,
    },
  ],
});

const billInput = (
  w: World,
  date: string,
  cents: number,
  kind: 'bill' | 'vendor_credit' = 'bill',
): BillInput => ({
  kind,
  vendorId: w.vendor,
  vendorRef: null,
  billDate: date,
  dueDate: null,
  termsId: null,
  memo: null,
  lines: [
    {
      description: 'Boxes',
      accountId: w.account['5200']!,
      quantity: null,
      unitPrice: null,
      amountCents: B(cents),
    },
  ],
});

async function sendNewInvoice(w: World, date: string, price = '1000.00'): Promise<string> {
  const id = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, date, price));
  await sendInvoice(w.roles.bookkeeper, id, { email: false });
  return id;
}

/** One of every document type, dated in M. */
async function everyDocument(w: World) {
  const bk = w.roles.bookkeeper;
  const invoiceId = await sendNewInvoice(w, inM(3), '1200.00');
  const paid = await recordPayment(bk, {
    customerId: w.customer,
    receivedOn: inM(4),
    method: 'check',
    reference: '4471',
    amountCents: B(50000),
    depositToAccountId: w.account['1000']!,
    memo: null,
    applications: [{ invoiceId, amountCents: B(50000) }],
  });
  const loose = await recordPayment(bk, {
    customerId: w.customer,
    receivedOn: inM(5),
    method: 'check',
    reference: null,
    amountCents: B(30000),
    depositToAccountId: null,
    memo: null,
    applications: [{ invoiceId, amountCents: B(20000) }],
  });
  const depositId = await makeDeposit(bk, {
    paymentIds: [loose.id],
    depositedOn: inM(6),
    bankAccountId: w.account['1000']!,
    feeCents: B(150),
    feeAccountId: w.account['6800']!,
    memo: null,
  });
  const refund = await refundCredit(bk, {
    from: { kind: 'payment', id: loose.id },
    amountCents: B(5000),
    refundedOn: inM(7),
    bankAccountId: w.account['1000']!,
    method: 'check',
    reference: null,
    memo: null,
  });
  const writeOff = await writeOffInvoice(bk, {
    invoiceId,
    amountCents: B(2500),
    date: inM(8),
    accountId: null,
    reason: 'Small difference',
  });
  const creditNoteId = await createInvoiceDraft(bk, 'credit_note', invoiceInput(w, inM(9), '100.00'));
  await sendInvoice(bk, creditNoteId, { email: false });
  const second = await sendNewInvoice(w, inM(9), '400.00');
  const editable = await sendNewInvoice(w, inM(9), '300.00');
  await applyCreditNote(bk, creditNoteId, second, B(10000));
  const bill = await createBill(bk, billInput(w, inM(10), 40000), {
    submit: { approverId: w.roles.approver.userId },
  });
  await approveBill(w.roles.approver, bill.id);
  const credit = await createBill(bk, billInput(w, inM(10), 4000, 'vendor_credit'), {
    submit: { approverId: w.roles.approver.userId },
  });
  await approveBill(w.roles.approver, credit.id);
  await applyVendorCredit(bk, credit.id, bill.id, B(4000));
  const billPayment = await recordBillPayment(bk, {
    vendorId: w.vendor,
    paidOn: inM(12),
    accountId: w.account['1000']!,
    method: 'check',
    reference: '1188',
    memo: null,
    applications: [{ billId: bill.id, amountCents: B(10000) }],
  });
  const card = await createExpense(
    w.roles.submitter,
    {
      kind: 'card',
      spentOn: inM(13),
      merchant: 'Uline',
      paidFromAccountId: w.account['2100']!,
      amountCents: B(4599),
      memo: null,
      lines: [{ accountId: w.account['5200']!, amountCents: B(4599) }],
    },
    { submit: { approverId: w.roles.approver.userId } },
  );
  await approveExpense(w.roles.approver, card.id);
  const own = await createExpense(
    w.roles.submitter,
    {
      kind: 'reimbursement',
      spentOn: inM(14),
      merchant: 'Hardware store',
      paidFromAccountId: null,
      amountCents: B(1500),
      memo: null,
      lines: [{ accountId: w.account['5200']!, amountCents: B(1500) }],
    },
    { submit: { approverId: w.roles.approver.userId } },
  );
  await approveExpense(w.roles.approver, own.id);
  const paidBack = await payReimbursements(bk, {
    expenseIds: [own.id],
    paidOn: inM(15),
    accountId: w.account['1000']!,
    method: 'ach',
    reference: null,
    memo: null,
  });
  const transfer = await recordTransfer(bk, {
    fromAccountId: w.account['1000']!,
    toAccountId: w.savings,
    transferredOn: inM(16),
    amountCents: B(2500),
    memo: 'Move',
  });
  const manual = await postManualEntry(bk, {
    date: inM(17),
    memo: 'Rent fix',
    lines: [
      { accountId: w.account['6000']!, debitCents: B(9900), creditCents: B(0), memo: null },
      { accountId: w.account['1000']!, debitCents: B(0), creditCents: B(9900), memo: null },
    ],
  });
  return {
    invoiceId,
    second,
    editable,
    creditNoteId,
    paid: paid.id,
    loose: loose.id,
    depositId,
    refund: refund.id,
    writeOff: writeOff.id,
    bill: bill.id,
    credit: credit.id,
    billPayment: billPayment.id,
    card: card.id,
    own: own.id,
    paidBack: paidBack.id,
    transfer: transfer.id,
    manual,
  };
}

const WIDE = { retry: 0, timeout: 300_000 };

describe.skipIf(!ready)('QuickBooks Online sync on the database', () => {
  let w: World;
  let sandbox: QboSandbox;
  let docs: Awaited<ReturnType<typeof everyDocument>>;
  const run = (ctx: DomainContext = w.owner) => runSyncWorker(ctx, { limit: 500 });
  const objects = (localType: string) =>
    w.org.query<{
      local_id: string;
      remote_id: string | null;
      status: string;
      remote_sync_token: string | null;
      last_error: string | null;
      stopped_at: string | null;
    }>(
      'select local_id, remote_id, status, remote_sync_token, last_error, stopped_at from ledger.sync_objects where org_id = $1 and local_type = $2',
      [w.org.orgId, localType],
    );
  const queue = () =>
    w.org.query<{
      local_type: string;
      local_id: string;
      attempts: number;
      parked_at: string | null;
      last_error: string | null;
    }>(
      'select local_type, local_id, attempts, parked_at, last_error from ledger.sync_queue where org_id = $1',
      [w.org.orgId],
    );
  const due = () =>
    w.org.query(
      "update ledger.sync_queue set next_try_at = now() - interval '1 second', claimed_until = null where org_id = $1",
      [w.org.orgId],
    );
  const creates = (entity: string) =>
    sandbox.requests.filter(
      (request) =>
        request.method === 'POST' && request.path === entity.toLowerCase() && !request.path.includes('?'),
    ).length;

  async function connect(ctx: DomainContext, realm = sandbox.realmId, code = 'good-code') {
    const started = await startConnect(ctx);
    const state = new URL(started.url).searchParams.get('state')!;
    return finishConnect(ctx, { code, realmId: realm, state, nonce: started.nonce });
  }

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    vi.stubEnv('QBO_WEBHOOK_VERIFIER', 'qbo-verifier-token-test');
    sandbox = new QboSandbox();
    // The company already has a few accounts with Ledger's numbers and names, and Harbor as a customer.
    sandbox.seedAccount('Checking', 'Bank', 'Checking', '1000');
    sandbox.seedAccount('Kitting and assembly', 'Income', 'ServiceFeeIncome', '4000');
    sandbox.seedParty('Customer', 'Harbor Roast Collective', 'ap@harbor.example');
    setProviderOverride(sandbox.provider());
    w = await makeWorld('sync');
  }, 240_000);
  afterAll(async () => {
    setProviderOverride(null);
    vi.unstubAllEnvs();
    await w?.org.destroy();
  });

  it('connects with a signed state and keeps the tokens sealed', async () => {
    const started = await startConnect(w.owner);
    const state = new URL(started.url).searchParams.get('state')!;
    expect(
      (
        await failure(
          finishConnect(w.owner, {
            code: 'good-code',
            realmId: sandbox.realmId,
            state,
            nonce: 'another-browser',
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');
    expect(
      (
        await failure(
          finishConnect(w.owner, {
            code: 'good-code',
            realmId: sandbox.realmId,
            state: `${state.split('.')[0]}.forged`,
            nonce: started.nonce,
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');
    expect(
      (
        await failure(
          finishConnect(w.roles.bookkeeper, {
            code: 'good-code',
            realmId: sandbox.realmId,
            state,
            nonce: started.nonce,
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');
    expect(
      await finishConnect(w.owner, {
        code: 'good-code',
        realmId: sandbox.realmId,
        state,
        nonce: started.nonce,
      }),
    ).toEqual({ kind: 'connected', companyName: 'Sandbox Company US 1', resumed: false });
    const [row] = await w.org.query<{
      status: string;
      access_token_enc: string;
      refresh_token_enc: string;
      mapped_at: string | null;
    }>(
      'select status, access_token_enc, refresh_token_enc, mapped_at from ledger.sync_connections where org_id = $1',
      [w.org.orgId],
    );
    expect(row!.status).toBe('connected');
    expect(row!.access_token_enc).toMatch(/^v1\./);
    expect(row!.access_token_enc).not.toContain(sandbox.accessToken);
    expect(row!.mapped_at).toBeNull();
    // Nothing is sent before the accounts are matched.
    expect((await run()).reason).toBe('Finish matching accounts before anything is sent.');
  }, 60_000);

  it('queues in the posting transaction: a refused post queues nothing; opening entries never queue', async () => {
    const closed = addMonths(THIS_MONTH, -3);
    await w.org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, $2::date, 'closed', now())`,
      [w.org.orgId, `${closed}-01`],
    );
    const draft = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, `${closed}-10`));
    expect((await failure(sendInvoice(w.roles.bookkeeper, draft, { email: false })))?.code).toBe('CONFLICT');
    expect((await queue()).filter((row) => row.local_id === draft)).toEqual([]);
    await withOrg(w.org.orgId, () =>
      db.transaction((tx) => enqueueForEntry(tx, w.owner, 'opening', draft, `${closed}-10`)),
    );
    expect((await queue()).filter((row) => row.local_id === draft)).toEqual([]);
    await w.org.query('delete from ledger.periods where org_id = $1', [w.org.orgId]);
    await w.org.query('update ledger.invoices set deleted_at = now() where org_id = $1 and id = $2', [
      w.org.orgId,
      draft,
    ]);
    docs = await everyDocument(w);
    const queued = new Set((await queue()).map((row) => row.local_type));
    for (const type of [
      'invoice',
      'payment',
      'deposit',
      'refund',
      'write_off',
      'credit_note',
      'credit_application',
      'bill',
      'vendor_credit',
      'vendor_credit_application',
      'bill_payment',
      'expense',
      'reimbursement',
      'reimbursement_payment',
      'transfer',
      'manual',
    ])
      expect(queued, type).toContain(type);
  }, 240_000);

  it('suggests matches in the wizard, refuses to create what QuickBooks keeps itself, and saves', async () => {
    const wizard = await mappingWizard(w.owner);
    const byNumber = new Map(wizard.accounts.map((row) => [row.number, row]));
    expect(byNumber.get('1100')!.suggestion).toMatchObject({
      kind: 'match',
      by: 'role',
      remoteId: sandbox.accountId('Accounts Receivable (A/R)'),
    });
    expect(byNumber.get('2400')!.suggestion).toMatchObject({
      kind: 'match',
      remoteId: sandbox.accountId('Accounts Receivable (A/R)'),
    });
    expect(byNumber.get('1000')!.suggestion).toMatchObject({
      kind: 'match',
      by: 'number',
      remoteId: sandbox.accountId('Checking'),
    });
    expect(byNumber.get('4100')!.suggestion).toEqual({ kind: 'create' });
    expect(wizard.parties.find((row) => row.id === w.customer)!.suggestion).toMatchObject({
      kind: 'match',
      by: 'name',
    });
    const choices = wizard.accounts.map((row) => ({
      id: row.id,
      choice: row.suggestion.kind === 'match' ? row.suggestion.remoteId : 'create',
    }));
    const refused = await failure(
      saveMapping(w.owner, {
        accounts: choices.map((row) =>
          row.id === byNumber.get('1100')!.id ? { ...row, choice: 'create' } : row,
        ),
        terms: [],
        parties: [],
        openings: [],
        startDate: `${addMonths(THIS_MONTH, -2)}-01`,
        taxMode: 'item_liability',
      }),
    );
    expect(refused?.message).toContain('1100 Money owed to you');
    expect(
      (
        await failure(
          saveMapping(w.roles.bookkeeper, {
            accounts: choices,
            terms: [],
            parties: [],
            openings: [],
            startDate: `${M}-01`,
            taxMode: 'item_liability',
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');
    const saved = await saveMapping(w.owner, {
      accounts: choices,
      terms: [],
      parties: wizard.parties.map((row) => ({
        kind: row.kind,
        id: row.id,
        choice: row.suggestion.kind === 'match' ? row.suggestion.remoteId : 'create',
      })),
      openings: [],
      startDate: `${addMonths(THIS_MONTH, -2)}-01`,
      taxMode: 'item_liability',
    });
    expect(saved.created).toBe(choices.filter((row) => row.choice === 'create').length);
    expect(saved.queued).toBeGreaterThanOrEqual(16);
    const [ext] = await w.org.query<{ refs: Record<string, string> }>(
      'select external_refs as refs from ledger.customer_profiles where org_id = $1 and customer_id = $2',
      [w.org.orgId, w.customer],
    );
    expect(ext!.refs.qbo_customer_id).toBeTruthy();
  }, 120_000);

  it(
    'creates every document type once, with the same amounts per account, and does not send an unchanged one again',
    async () => {
      const result = await run();
      expect(result).toMatchObject({ ran: true, failed: 0, parked: 0, conflicts: 0 });
      expect(result.pushed).toBeGreaterThanOrEqual(16);
      expect(await queue()).toEqual([]);
      expect(sandbox.count('Invoice')).toBe(3);
      expect(sandbox.count('CreditMemo')).toBe(2); // the credit note and the write off
      expect(sandbox.count('Payment')).toBe(4); // two payments, the credit applied, the write off applied
      expect(sandbox.count('Deposit')).toBe(1);
      expect(sandbox.count('Bill')).toBe(1);
      expect(sandbox.count('VendorCredit')).toBe(1);
      expect(sandbox.count('BillPayment')).toBe(2); // the payment and the vendor credit applied
      expect(sandbox.count('Purchase')).toBe(1);
      expect(sandbox.count('Transfer')).toBe(1);
      expect(sandbox.count('JournalEntry')).toBe(4); // refund, own money expense, paying back, manual entry
      // The vendor went over as a new vendor; the customer matched the one already there.
      expect(sandbox.count('Vendor')).toBe(1);
      expect(sandbox.count('Customer')).toBe(1);
      const [invoice] = sandbox
        .rows('Invoice')
        .filter((row) => row.DocNumber && (row.Line as unknown[]).length > 0);
      expect(invoice!.PrivateNote).toContain('KitStak Ledger');
      const before = sandbox.requests.length;
      await w.org.query('select 1');
      expect(await sendAgainRange(w.owner, M)).toBeGreaterThanOrEqual(16);
      const again = await run();
      expect(again.pushed).toBe(0);
      expect(again.unchanged).toBeGreaterThanOrEqual(16);
      expect(sandbox.requests.slice(before).filter((request) => request.method === 'POST')).toEqual([]);
      expect(await syncChipFor(w.owner, 'invoice', docs.invoiceId)).toEqual({
        status: 'synced',
        words: 'In QuickBooks',
      });
    },
    WIDE.timeout,
  );

  it('passes the totals check to the cent for the seeded month', async () => {
    const report = await checkParity(w.owner, M);
    expect(report.error).toBeNull();
    expect(report.differences).toEqual([]);
    expect(report.matches).toBe(true);
    expect(report.compared).toBeGreaterThan(5);
    const view = await closeMonthView(w.owner, M);
    expect(view.steps.find((step) => step.key === 'sync_clear')).toMatchObject({ status: 'done' });
  }, 120_000);

  it(
    'keeps Customer credits in QuickBooks Accounts Receivable: kept apart, the totals differ as QuickBooks books them',
    async () => {
      const ar = sandbox.accountId('Accounts Receivable (A/R)');
      const apart = sandbox.seedAccount(
        'Customer credits',
        'Other Current Liability',
        'OtherCurrentLiabilities',
      );
      const wizard = await mappingWizard(w.owner);
      const credits = wizard.accounts.find((row) => row.number === '2400')!;
      const choices = wizard.accounts.map((row) => ({
        id: row.id,
        choice: row.id === credits.id ? apart : (row.current ?? 'skip'),
      }));
      const refused = await failure(
        saveMapping(w.owner, {
          accounts: choices,
          terms: [],
          parties: [],
          openings: [],
          startDate: `${addMonths(THIS_MONTH, -2)}-01`,
          taxMode: 'item_liability',
        }),
      );
      expect(refused?.code).toBe('VALIDATION');
      expect(refused?.message).toContain(
        'Match 2400 Customer credits to the QuickBooks Accounts Receivable account.',
      );
      // Mapped apart anyway (as the live run once was): the refund goes to that account, while QuickBooks keeps
      // the unapplied 100.00 of the loose payment as a minus in A/R. The two differences net to zero.
      const remap = async (remoteId: string) => {
        await w.org.query(
          `update ledger.sync_objects set remote_id = $3 where org_id = $1 and local_type = 'account' and local_id = $2`,
          [w.org.orgId, credits.id, remoteId],
        );
        await w.org.query(
          `update ledger.sync_objects set pushed_hash = 'remapped' where org_id = $1 and local_type = 'refund' and local_id = $2`,
          [w.org.orgId, docs.refund],
        );
        await sendAgainRange(w.owner, M);
        expect(await run()).toMatchObject({ pushed: 1, failed: 0, parked: 0 });
      };
      await remap(apart);
      const refund = sandbox
        .rows('JournalEntry')
        .find((row) =>
          (row.Line as { JournalEntryLineDetail: { AccountRef: { value: string } } }[]).some(
            (line) => line.JournalEntryLineDetail.AccountRef.value === apart,
          ),
        );
      expect(refund).toBeTruthy();
      const apartReport = await checkParity(w.owner, M);
      expect(apartReport.differences.map((row) => [row.remoteName, row.differenceCents]).sort()).toEqual([
        ['Accounts Receivable (A/R)', '10000'],
        ['Customer credits', '-10000'],
      ]);
      // Matched to A/R, the refund debits A/R for the customer and the totals agree to the cent.
      await remap(ar);
      const line = (
        sandbox.rows('JournalEntry').find((row) => row.Id === refund!.Id)!.Line as {
          JournalEntryLineDetail: {
            AccountRef: { value: string };
            Entity?: { EntityRef: { value: string } };
          };
        }[]
      ).find((row) => row.JournalEntryLineDetail.AccountRef.value === ar)!;
      expect(line.JournalEntryLineDetail.Entity?.EntityRef.value).toBeTruthy();
      const report = await checkParity(w.owner, M);
      expect(report.differences).toEqual([]);
      expect(report.matches).toBe(true);
    },
    WIDE.timeout,
  );

  it(
    'updates an edited invoice in place and voids what was voided',
    async () => {
      const doc = await readInvoiceDocument(w.owner, docs.editable);
      await editSentInvoice(
        w.roles.bookkeeper,
        docs.editable,
        invoiceInput(w, inM(9), '450.00'),
        doc.version,
      );
      await voidTransfer(w.roles.bookkeeper, docs.transfer, 'Typed twice');
      await voidBillPayment(w.roles.bookkeeper, docs.billPayment, 'Check lost');
      const invoices = sandbox.count('Invoice');
      const result = await run();
      expect(result).toMatchObject({ pushed: 1, voided: 2, failed: 0 });
      expect(sandbox.count('Invoice')).toBe(invoices);
      const [remote] = await objects('invoice').then((rows) =>
        rows.filter((row) => row.local_id === docs.editable),
      );
      const updated = sandbox.rows('Invoice').find((row) => row.Id === remote!.remote_id)!;
      expect(updated.TotalAmt).toBe(450);
      expect(updated.SyncToken).toBe('1');
      expect(sandbox.count('Transfer')).toBe(0);
      expect(sandbox.rows('BillPayment').filter((row) => row.Voided === true)).toHaveLength(1);
      // The month moved again, so its totals need checking again before close.
      const view = await closeMonthView(w.owner, M);
      expect(view.steps.find((step) => step.key === 'sync_clear')).toMatchObject({ status: 'blocked' });
      expect((await checkParity(w.owner, M)).matches).toBe(true);
    },
    WIDE.timeout,
  );

  it(
    'retries a timeout that landed in QuickBooks without making a second invoice',
    async () => {
      const id = await sendNewInvoice(w, inM(20), '777.00');
      const invoices = sandbox.count('Invoice');
      sandbox.fail({ kind: 'timeout_after_write', match: 'invoice' });
      const first = await run();
      expect(first.failed).toBe(1);
      expect(sandbox.count('Invoice')).toBe(invoices + 1);
      const [row] = (await queue()).filter((item) => item.local_id === id);
      expect(row).toMatchObject({
        attempts: 1,
        parked_at: null,
        last_error: 'QuickBooks did not answer in time. Ledger tries again on its own.',
      });
      expect(await syncChipFor(w.owner, 'invoice', id)).toEqual({
        status: 'waiting',
        words: 'Trying QuickBooks again',
      });
      await due();
      const second = await run();
      expect(second.pushed).toBe(1);
      expect(sandbox.count('Invoice')).toBe(invoices + 1);
    },
    WIDE.timeout,
  );

  // F-176: QuickBooks took the send, its answer was lost, and the record changed before the retry. The
  // retry reuses the request id, so QuickBooks answers with what it took the first time.
  const edit = async (id: string, price: string) =>
    editSentInvoice(
      w.roles.bookkeeper,
      id,
      invoiceInput(w, inM(20), price),
      (await readInvoiceDocument(w.owner, id)).version,
    );
  const inQuickBooks = async (id: string) => {
    const [row] = (await objects('invoice')).filter((item) => item.local_id === id);
    return { row: row!, remote: sandbox.rows('Invoice').find((item) => item.Id === row!.remote_id)! };
  };
  const loseAnswer = async () => {
    sandbox.fail({ kind: 'timeout_after_write', match: 'invoice' });
    expect((await run()).failed).toBe(1);
  };

  it(
    'sends an edit made after a new invoice landed but its answer was lost',
    async () => {
      const invoices = sandbox.count('Invoice');
      const id = await sendNewInvoice(w, inM(20), '701.00');
      await loseAnswer();
      await edit(id, '702.00');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      expect(sandbox.count('Invoice')).toBe(invoices + 1);
      const { row, remote } = await inQuickBooks(id);
      expect(remote.TotalAmt).toBe(702);
      expect(row).toMatchObject({ status: 'synced', remote_sync_token: remote.SyncToken });
      expect((await queue()).filter((item) => item.local_id === id)).toEqual([]);
    },
    WIDE.timeout,
  );

  it(
    'sends the newest of several edits when each answer was lost, also back to an earlier one',
    async () => {
      const id = await sendNewInvoice(w, inM(20), '711.00');
      await run();
      const invoices = sandbox.count('Invoice');
      await edit(id, '712.00');
      await loseAnswer();
      // The change feed shows our own edit, which is no conflict.
      expect((await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 })).conflicts).toBe(0);
      await edit(id, '713.00');
      await due();
      await loseAnswer();
      await edit(id, '712.00');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      expect((await inQuickBooks(id)).remote.TotalAmt).toBe(712);
      // The answer to the edit is lost, and the edit is taken back to what QuickBooks last confirmed.
      await edit(id, '714.00');
      await loseAnswer();
      await edit(id, '712.00');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      const { row, remote } = await inQuickBooks(id);
      expect(remote.TotalAmt).toBe(712);
      expect(row).toMatchObject({ status: 'synced', remote_sync_token: remote.SyncToken });
      expect(sandbox.count('Invoice')).toBe(invoices);
    },
    WIDE.timeout,
  );

  it(
    'voids in QuickBooks an invoice that landed but was voided here before its answer came',
    async () => {
      const id = await sendNewInvoice(w, inM(20), '721.00');
      const invoices = sandbox.count('Invoice');
      await loseAnswer();
      await voidInvoice(w.roles.bookkeeper, id, 'Sent twice');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      // Voided ones are not counted, so nothing stays open there.
      expect(sandbox.count('Invoice')).toBe(invoices);
      expect((await inQuickBooks(id)).remote).toMatchObject({ Voided: true, TotalAmt: 0 });
    },
    WIDE.timeout,
  );

  it(
    'voids after a refusal without sending the refused version again',
    async () => {
      const refuse = () =>
        sandbox.fail({ kind: 'fault', match: 'invoice', code: '6210', message: 'Account Period Closed' });
      // Never in QuickBooks: nothing is made there.
      const fresh = await sendNewInvoice(w, inM(20), '731.00');
      refuse();
      expect((await run()).failed).toBe(1);
      const made = creates('Invoice');
      await voidInvoice(w.roles.bookkeeper, fresh, 'Not needed');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      expect(creates('Invoice')).toBe(made);
      expect((await inQuickBooks(fresh)).row).toMatchObject({ status: 'skipped', remote_id: null });
      // Already there: the void goes, though the edit before it was refused.
      const sent = await sendNewInvoice(w, inM(20), '732.00');
      await run();
      await edit(sent, '733.00');
      refuse();
      expect((await run()).failed).toBe(1);
      await voidInvoice(w.roles.bookkeeper, sent, 'Not needed');
      await due();
      refuse();
      // One more refusal is waiting: only the void itself may meet it.
      expect((await run()).failed).toBe(1);
      expect(sandbox.requests.at(-1)!.path).toBe('invoice?void');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      expect((await inQuickBooks(sent)).remote).toMatchObject({ Voided: true });
    },
    WIDE.timeout,
  );

  it(
    'finishes a deposit that never landed and was voided before the retry',
    async () => {
      const paid = await recordPayment(w.roles.bookkeeper, {
        customerId: w.customer,
        receivedOn: inM(20),
        method: 'check',
        reference: '7400',
        amountCents: B(74000),
        depositToAccountId: null,
        memo: null,
        applications: [],
      });
      await run();
      const deposits = sandbox.count('Deposit');
      const id = await makeDeposit(w.roles.bookkeeper, {
        bankAccountId: w.account['1000']!,
        depositedOn: inM(20),
        paymentIds: [paid.id],
        feeCents: B(0),
        feeAccountId: null,
        memo: null,
      });
      sandbox.fail({ kind: 'timeout', match: 'deposit' });
      expect((await run()).failed).toBe(1);
      await voidDeposit(w.roles.bookkeeper, id, 'Wrong day');
      await due();
      expect(await run()).toMatchObject({ failed: 0, parked: 0 });
      expect(sandbox.count('Deposit')).toBe(deposits);
      expect((await objects('deposit')).find((row) => row.local_id === id)).toMatchObject({
        status: 'skipped',
        remote_id: null,
      });
    },
    WIDE.timeout,
  );

  it(
    'finds a change or a delete made in QuickBooks while the answer to our edit was lost',
    async () => {
      const id = await sendNewInvoice(w, inM(20), '751.00');
      await run();
      await edit(id, '752.00');
      await loseAnswer();
      const { remote } = await inQuickBooks(id);
      const lines = remote.Line as { Amount: number; DetailType: string }[];
      sandbox.editInQuickBooks('Invoice', remote.Id, {
        Line: [{ ...lines[0]!, Amount: 759 }, ...lines.slice(1)],
      });
      await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 1 });
      const conflict = async () =>
        (await accountingPage(w.owner)).conflicts.find((row) => row.ledger?.totalCents?.startsWith('75'))!;
      await resolveConflict(w.owner, (await conflict()).id, 'send_ledger');
      await run();
      expect((await inQuickBooks(id)).remote.TotalAmt).toBe(752);

      await edit(id, '753.00');
      await loseAnswer();
      sandbox.deleteInQuickBooks('Invoice', remote.Id);
      await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      await resolveConflict(w.owner, (await conflict()).id, 'send_ledger');
      await due();
      await run();
      const again = await inQuickBooks(id);
      expect(again.row.remote_id).not.toBe(remote.Id);
      expect(again.remote).toMatchObject({ TotalAmt: 753 });
    },
    WIDE.timeout,
  );

  it(
    'voids an invoice emailed from QuickBooks while the answer to our edit was lost',
    async () => {
      for (const edited of [true, false]) {
        const id = await sendNewInvoice(w, inM(20), '761.00');
        await run();
        await edit(id, '762.00');
        await loseAnswer();
        const { remote } = await inQuickBooks(id);
        sandbox.editInQuickBooks('Invoice', remote.Id, { EmailStatus: 'EmailSent' });
        await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
        if (!edited) {
          await due();
          expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
          expect((await inQuickBooks(id)).row.remote_sync_token).toBe(
            (await inQuickBooks(id)).remote.SyncToken,
          );
        }
        await voidInvoice(w.roles.bookkeeper, id, 'Not needed');
        await due();
        if (edited) {
          // The answer to the void is lost too, after the token was read again.
          sandbox.fail({ kind: 'timeout_after_write', match: 'invoice' });
          await run();
          await due();
        }
        expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
        expect((await inQuickBooks(id)).remote).toMatchObject({ Voided: true });
        expect((await queue()).filter((item) => item.local_id === id)).toEqual([]);
      }
    },
    WIDE.timeout,
  );

  it(
    'does not take "that number is used" as proof that a send whose answer was lost never landed',
    async () => {
      const id = await sendNewInvoice(w, inM(20), '771.00');
      await loseAnswer();
      await voidInvoice(w.roles.bookkeeper, id, 'Not needed');
      await due();
      sandbox.fail({
        kind: 'fault',
        match: 'invoice',
        code: '6140',
        message: 'Duplicate Document Number Error',
      });
      expect((await run()).failed).toBe(1);
      expect((await inQuickBooks(id)).row.status).toBe('failed');
      await due();
      expect(await run()).toMatchObject({ failed: 0, conflicts: 0 });
      expect((await inQuickBooks(id)).remote).toMatchObject({ Voided: true });
    },
    WIDE.timeout,
  );

  it(
    'remembers what landed when the sign in is refused before the rest of the send',
    async () => {
      const invoiceId = await sendNewInvoice(w, inM(20), '781.00');
      await run();
      const memos = sandbox.count('CreditMemo');
      const writeOff = await writeOffInvoice(w.roles.bookkeeper, {
        invoiceId,
        amountCents: B(1500),
        date: inM(21),
        accountId: null,
        reason: 'Rounding',
      });
      // The credit memo lands. The payment that applies it meets a 401, and the refresh is refused.
      sandbox.fail({ kind: 'unauthorized', match: 'payment' });
      sandbox.refuseRefresh = true;
      await run();
      expect(sandbox.count('CreditMemo')).toBe(memos + 1);
      sandbox.refuseRefresh = false;
      await connect(w.owner);
      await reverseWriteOff(w.owner, writeOff.id);
      await due();
      expect(await run()).toMatchObject({ ran: true, failed: 0, conflicts: 0 });
      expect(sandbox.count('CreditMemo')).toBe(memos);
    },
    WIDE.timeout,
  );

  it(
    'turns a change made in QuickBooks into a conflict through the signed webhook, and settles both ways',
    async () => {
      const [invoice] = (await objects('invoice')).filter((row) => row.local_id === docs.invoiceId);
      const remote = sandbox.rows('Invoice').find((row) => row.Id === invoice!.remote_id)!;
      const lines = remote.Line as { Amount: number; DetailType: string }[];
      sandbox.editInQuickBooks('Invoice', remote.Id, {
        Line: [{ ...lines[0]!, Amount: 1150 }, ...lines.slice(1)],
      });
      // The webhook route checks the signature before saving anything.
      const { POST } = await import('@/app/api/v1/webhooks/qbo/route');
      const body = JSON.stringify({
        eventNotifications: [
          {
            realmId: sandbox.realmId,
            dataChangeEvent: {
              entities: [
                {
                  name: 'Invoice',
                  id: remote.Id,
                  operation: 'Update',
                  lastUpdated: new Date().toISOString(),
                },
              ],
            },
          },
        ],
      });
      expect(
        (
          await POST(
            new Request('http://localhost/api/v1/webhooks/qbo', {
              method: 'POST',
              body,
              headers: { 'intuit-signature': 'bad' },
            }),
          )
        ).status,
      ).toBe(401);
      const ok = await POST(
        new Request('http://localhost/api/v1/webhooks/qbo', {
          method: 'POST',
          body,
          headers: { 'intuit-signature': webhookSignature(body, 'qbo-verifier-token-test') },
        }),
      );
      expect(ok.status).toBe(200);
      expect(await recordWebhook(JSON.parse(body))).toBe(0); // the same notification twice records once
      const seen = await readRemoteChanges(w.owner, { settleSeconds: 0 });
      expect(seen.conflicts).toBe(1);
      expect((await objects('invoice')).find((row) => row.local_id === docs.invoiceId)!.status).toBe(
        'conflict',
      );
      const page = await accountingPage(w.owner);
      const conflict = page.conflicts.find((row) => row.kind === 'changed_in_remote')!;
      expect(conflict.ledger!.totalCents).toBe('120000');
      expect(conflict.remote!.totalCents).toBe('115000');
      expect(await syncChipFor(w.owner, 'invoice', docs.invoiceId)).toMatchObject({ status: 'conflict' });
      // The close step for the month is blocked while it is open.
      expect((await closeMonthView(w.owner, M)).steps.find((step) => step.key === 'sync_clear')!.status).toBe(
        'blocked',
      );
      expect((await failure(resolveConflict(w.roles.bookkeeper, conflict.id, 'send_ledger')))?.code).toBe(
        'FORBIDDEN',
      );
      await resolveConflict(w.owner, conflict.id, 'send_ledger');
      expect((await run()).pushed).toBe(1);
      expect(sandbox.rows('Invoice').find((row) => row.Id === remote.Id)!.TotalAmt).toBe(1200);

      // Keep QuickBooks on another one: logged and never sent again.
      const [bill] = await objects('bill');
      const remoteBill = sandbox.rows('Bill').find((row) => row.Id === bill!.remote_id)!;
      sandbox.editInQuickBooks('Bill', remoteBill.Id, { TxnDate: inM(11) });
      await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      const billConflict = (await accountingPage(w.owner)).conflicts.find(
        (row) => row.label.startsWith('BILL') || row.what === 'Bill',
      )!;
      await resolveConflict(w.owner, billConflict.id, 'keep_remote', 'Our accountant moved the date');
      expect((await objects('bill'))[0]).toMatchObject({ status: 'skipped' });
      expect((await objects('bill'))[0]!.stopped_at).not.toBeNull();
      const [logged] = await w.org.query<{ verb: string }>(
        `select verb from ledger.activity where org_id = $1 and verb = 'sync.resolved' and after->>'choice' = 'keep_remote'`,
        [w.org.orgId],
      );
      expect(logged).toBeDefined();
      expect(
        (await accountingPage(w.owner)).stopped.some((row) => row.note === 'Our accountant moved the date'),
      ).toBe(true);
      await sendAgainRange(w.owner, M);
      await run();
      expect(sandbox.rows('Bill').find((row) => row.Id === remoteBill.Id)!.TxnDate).toBe(inM(11));
    },
    WIDE.timeout,
  );

  it(
    'refetches on a stale SyncToken: a change Ledger does not own goes through, an owned one conflicts',
    async () => {
      const [object] = (await objects('invoice')).filter((row) => row.local_id === docs.editable);
      // Someone emails it from QuickBooks: the token moves, the owned fields do not.
      sandbox.editInQuickBooks('Invoice', object!.remote_id!, {
        EmailStatus: 'EmailSent',
        PrivateNote: 'emailed from QuickBooks',
      });
      let doc = await readInvoiceDocument(w.owner, docs.editable);
      await editSentInvoice(
        w.roles.bookkeeper,
        docs.editable,
        invoiceInput(w, inM(9), '460.00'),
        doc.version,
      );
      expect(await run()).toMatchObject({ pushed: 1, conflicts: 0, failed: 0 });
      expect(sandbox.rows('Invoice').find((row) => row.Id === object!.remote_id)!.TotalAmt).toBe(460);
      // Someone changes an amount there, and Ledger changes it too before seeing the change.
      const remote = sandbox.rows('Invoice').find((row) => row.Id === object!.remote_id)!;
      const lines = remote.Line as { Amount: number; DetailType: string }[];
      sandbox.editInQuickBooks('Invoice', remote.Id, {
        Line: [{ ...lines[0]!, Amount: 470 }, ...lines.slice(1)],
      });
      doc = await readInvoiceDocument(w.owner, docs.editable);
      await editSentInvoice(
        w.roles.bookkeeper,
        docs.editable,
        invoiceInput(w, inM(9), '480.00'),
        doc.version,
      );
      expect(await run()).toMatchObject({ pushed: 0, conflicts: 1 });
      expect(sandbox.rows('Invoice').find((row) => row.Id === remote.Id)!.TotalAmt).toBe(470);
      const conflict = (await accountingPage(w.owner)).conflicts.find(
        (row) => row.ledger?.totalCents === '48000',
      )!;
      await resolveConflict(w.owner, conflict.id, 'send_ledger');
      await run();
      expect(sandbox.rows('Invoice').find((row) => row.Id === remote.Id)!.TotalAmt).toBe(480);
    },
    WIDE.timeout,
  );

  it(
    'brings a record made in QuickBooks into Ledger and sends nothing back; ignores another',
    async () => {
      const customerRemote = (await objects('customer'))[0]!.remote_id!;
      const revenue = (
        await w.org.query<{ remote_id: string }>(
          `select remote_id from ledger.sync_objects where org_id = $1 and local_type = 'account_item' limit 1`,
          [w.org.orgId],
        )
      )[0]!.remote_id;
      const made = sandbox.makeInQuickBooks('Invoice', {
        DocNumber: '1001',
        TxnDate: inM(21),
        CustomerRef: { value: customerRemote, name: 'Harbor Roast Collective' },
        Line: [
          {
            DetailType: 'SalesItemLineDetail',
            Amount: 250,
            Description: 'Rush order',
            SalesItemLineDetail: { ItemRef: { value: revenue }, Qty: 1, UnitPrice: 250 },
          },
        ],
      });
      const other = sandbox.makeInQuickBooks('Bill', {
        DocNumber: 'X-9',
        TxnDate: inM(21),
        VendorRef: { value: (await objects('vendor'))[0]!.remote_id! },
        Line: [
          {
            DetailType: 'AccountBasedExpenseLineDetail',
            Amount: 12,
            AccountBasedExpenseLineDetail: { AccountRef: { value: sandbox.accountId('Checking') } },
          },
        ],
      });
      const old = sandbox.makeInQuickBooks('Invoice', {
        DocNumber: '900',
        TxnDate: `${addMonths(THIS_MONTH, -6)}-01`,
        CustomerRef: { value: customerRemote },
        Line: [],
      });
      const feed = await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      expect(feed.madeInRemote).toBe(2); // the one before the start date is left out
      const page = await accountingPage(w.owner);
      expect(page.made.map((row) => row.label)).toEqual(
        expect.arrayContaining([
          'Invoice 1001, Harbor Roast Collective',
          expect.stringContaining('Bill X-9'),
        ]),
      );
      expect(page.made.some((row) => row.label.includes(String(old.DocNumber)))).toBe(false);
      const madeRow = page.made.find((row) => row.label.startsWith('Invoice 1001'))!;
      const invoicesBefore = sandbox.count('Invoice');
      const requestsBefore = sandbox.requests.filter((request) => request.method === 'POST').length;
      const brought = await bringIntoLedger(w.owner, madeRow.id);
      expect(brought.localType).toBe('invoice');
      const [ledgerInvoice] = await w.org.query<{ status: string; total: string }>(
        'select status, total_cents::text as total from ledger.invoices where org_id = $1 and id = $2',
        [w.org.orgId, brought.localId],
      );
      expect(ledgerInvoice).toEqual({ status: 'sent', total: '25000' });
      expect((await objects('invoice')).find((row) => row.local_id === brought.localId)).toMatchObject({
        remote_id: made.Id,
        status: 'synced',
      });
      await run();
      expect(sandbox.count('Invoice')).toBe(invoicesBefore);
      expect(sandbox.requests.filter((request) => request.method === 'POST').length).toBe(requestsBefore);
      await ignoreRemote(
        w.owner,
        (await accountingPage(w.owner)).made.find((row) => row.label.includes('X-9'))!.id,
      );
      expect((await accountingPage(w.owner)).made).toEqual([]);
      // Seen again in the feed, an ignored one does not come back.
      sandbox.editInQuickBooks('Bill', other.Id, { PrivateNote: 'touched' });
      await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      expect((await accountingPage(w.owner)).made).toEqual([]);
    },
    WIDE.timeout,
  );

  it(
    'parks after 8 failures in plain words, blocks the close step, and Send again unparks',
    async () => {
      const bill = await createBill(w.roles.bookkeeper, billInput(w, inM(22), 1234), {
        submit: { approverId: w.roles.approver.userId },
      });
      await approveBill(w.roles.approver, bill.id);
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        sandbox.fail({
          kind: 'fault',
          code: '6210',
          message: 'Account Period Closed, Cannot Update Through Services API',
          match: 'bill',
        });
        await due();
        await run();
      }
      const [row] = (await queue()).filter((item) => item.local_id === bill.id);
      expect(row!.attempts).toBe(8);
      expect(row!.parked_at).not.toBeNull();
      const words = `QuickBooks says the ${new Date(`${M}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })} books are closed there. Ask your accountant to open it, or change the date in Ledger to an open month.`;
      expect(row!.last_error).toBe(words);
      const page = await accountingPage(w.owner);
      expect(page.problems.find((problem) => problem.localId === bill.id)).toMatchObject({
        parked: true,
        error: words,
      });
      expect(
        (await closeMonthView(w.owner, M)).steps.find((step) => step.key === 'sync_clear'),
      ).toMatchObject({ status: 'blocked' });
      const [note] = await w.org.query<{ kind: string }>(
        `select kind from core.notification_items where app = 'ledger' and org_id = $1 and kind = 'sync.parked'`,
        [w.org.orgId],
      );
      expect(note).toBeDefined();
      await sendAgain(w.owner, 'bill', bill.id);
      expect((await run()).pushed).toBe(1);
      expect((await queue()).filter((item) => item.local_id === bill.id)).toEqual([]);
    },
    WIDE.timeout,
  );

  it(
    're syncs a month creating only what is missing',
    async () => {
      const [object] = await objects('expense');
      // The purchase is missing on the QuickBooks side (someone deleted it there and Ledger forgot the link).
      sandbox.deleteInQuickBooks('Purchase', object!.remote_id!);
      await w.org.query(
        `update ledger.sync_objects set remote_id = null, remote_type = null, pushed_hash = null, status = 'pending' where org_id = $1 and local_type = 'expense' and local_id = $2`,
        [w.org.orgId, object!.local_id],
      );
      const purchases = creates('Purchase');
      const posts = sandbox.requests.filter((request) => request.method === 'POST').length;
      await sendAgainRange(w.owner, M);
      const result = await run();
      expect(result.pushed).toBe(1);
      expect(creates('Purchase')).toBe(purchases + 1);
      expect(sandbox.requests.filter((request) => request.method === 'POST').length).toBe(posts + 1);
    },
    WIDE.timeout,
  );

  it('lists the accounts that differ when QuickBooks books differ', async () => {
    // The bill made in QuickBooks and ignored above is in QuickBooks only: 12.00 on Checking and Accounts Payable.
    const before = await checkParity(w.owner, M);
    expect(before.matches).toBe(false);
    expect(before.differences.map((row) => [row.remoteName, row.differenceCents]).sort()).toEqual([
      ['Accounts Payable (A/P)', '1200'],
      ['Checking', '-1200'],
    ]);
    const checking = sandbox.accountId('Checking');
    sandbox.makeInQuickBooks('Transfer', {
      TxnDate: inM(23),
      FromAccountRef: { value: checking },
      ToAccountRef: { value: sandbox.accountId('Undeposited Funds') },
      Amount: 10,
      PrivateNote: 'Entered in QuickBooks',
    });
    const report = await checkParity(w.owner, M);
    expect(report.matches).toBe(false);
    expect(report.differences.map((row) => [row.remoteName, row.differenceCents]).sort()).toEqual([
      ['Accounts Payable (A/P)', '1200'],
      ['Checking', '-200'],
      ['Undeposited Funds', '-1000'],
    ]);
    expect(
      report.differences
        .find((row) => row.remoteName === 'Checking')!
        .ledgerAccounts.map((account) => account.number),
    ).toContain('1000');
  }, 120_000);

  it('reads the change feed from an ISO time, never Postgres text, and at most 30 days back', async () => {
    const cdcCalls = () =>
      sandbox.requests.filter((request) => request.method === 'GET' && request.path === 'cdc').length;
    // Read twice: the second starts from the cursor Postgres stored, which comes back as text. The company in memory
    // refuses anything but ISO 8601, as QuickBooks does, so both reads going through is the proof.
    const before = cdcCalls();
    expect((await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 })).missedBefore).toBeNull();
    expect((await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 })).polled).toBe(true);
    expect(cdcCalls()).toBe(before + 2);
    // Not read for 45 days: read from 30 days back, and say what was missed.
    await w.org.query(
      `update ledger.sync_connections set cdc_checked_at = now() - interval '45 days' where org_id = $1`,
      [w.org.orgId],
    );
    const gap = await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
    expect(gap.polled).toBe(true);
    expect(Date.parse(gap.missedBefore!)).toBeGreaterThan(Date.now() - 30 * 86_400_000);
    expect(Date.parse(gap.missedBefore!)).toBeLessThan(Date.now() - 29 * 86_400_000);
    const [logged] = await w.org.query<{ after: { message: string } }>(
      `select after from ledger.activity where org_id = $1 and verb = 'sync.feed_gap' order by created_at desc limit 1`,
      [w.org.orgId],
    );
    expect(logged!.after.message).toMatch(
      /^QuickBooks only shares the last 30 days of changes, and Ledger had not read them for longer than that\. Changes made in QuickBooks before \w+ \d+, \d{4} were not read\. Use Send again for those months so both sides match\.$/,
    );
    // The cursor moved on: the next read is an ordinary one.
    expect((await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 })).missedBefore).toBeNull();
  }, 60_000);

  it(
    'keeps two workers apart with the lease',
    async () => {
      const one = await sendNewInvoice(w, inM(24), '10.00');
      const two = await sendNewInvoice(w, inM(24), '20.00');
      const [a, b] = await Promise.all([claimRows(w.owner, 1), claimRows(w.owner, 1)]);
      const claimed = [...a, ...b].map((row) => row.local_id).sort();
      expect(claimed).toEqual([one, two].sort());
      expect(await claimRows(w.owner, 10)).toEqual([]);
      await due();
      await run();
    },
    WIDE.timeout,
  );

  // F-153: a worker can wait on QuickBooks past its five minute lease, and another then takes the row.
  /** Runs a worker whose first write to QuickBooks does `during` before it gets `answer`. */
  const slowRun = async (during: () => Promise<void>, answer?: () => Response) => {
    let first = true;
    const provider = new Proxy(sandbox, {
      get: (target, key) =>
        key === 'fetch'
          ? async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
              const isWrite = init?.method === 'POST' && String(input).includes('/invoice');
              if (!isWrite || !first) return target.fetch(input, init);
              first = false;
              await during();
              return answer ? answer() : target.fetch(input, init);
            }
          : Reflect.get(target, key, target),
    });
    return runSyncWorker(w.owner, { limit: 500, provider: QboSandbox.prototype.provider.call(provider) });
  };
  const leaseRunsOut = () =>
    w.org.query(
      "update ledger.sync_queue set claimed_until = now() - interval '1 second' where org_id = $1",
      [w.org.orgId],
    );

  it(
    'a worker that ran past its lease does not mark a record failed that another worker sent',
    async () => {
      const id = await sendNewInvoice(w, inM(24), '31.00');
      const invoices = sandbox.count('Invoice');
      const late = await slowRun(
        async () => {
          await leaseRunsOut();
          expect((await run()).pushed).toBe(1);
        },
        () => new Response('{}', { status: 503 }),
      );
      expect(late).toMatchObject({ pushed: 0, failed: 0, parked: 0 });
      expect(sandbox.count('Invoice')).toBe(invoices + 1);
      expect((await objects('invoice')).find((row) => row.local_id === id)).toMatchObject({
        status: 'synced',
        last_error: null,
      });
      expect((await queue()).filter((row) => row.local_id === id)).toEqual([]);
    },
    WIDE.timeout,
  );

  it(
    'a worker that ran past its lease does not take the row from the worker that holds it',
    async () => {
      const id = await sendNewInvoice(w, inM(24), '32.00');
      const row = async () =>
        (
          await w.org.query(
            'select attempts, claimed_until::text, parked_at, last_error, next_try_at::text from ledger.sync_queue where org_id = $1 and local_id = $2',
            [w.org.orgId, id],
          )
        )[0];
      // A failure, a rate limit and a success each come back after another worker claimed the row.
      const answers = [
        () => new Response('{}', { status: 503 }),
        () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } }),
        undefined,
      ];
      for (const answer of answers) {
        await due();
        let holder: unknown;
        await slowRun(async () => {
          await leaseRunsOut();
          expect(await claimRows(w.owner, 500)).toHaveLength(1);
          holder = await row();
        }, answer);
        expect(holder).toBeDefined();
        expect(await row()).toEqual(holder);
      }
      await due();
      await run();
      expect(await row()).toBeUndefined();
    },
    WIDE.timeout,
  );

  it(
    'a record queued again while it is being sent is sent again',
    async () => {
      const id = await sendNewInvoice(w, inM(24), '33.00');
      await slowRun(async () => {
        await db.transaction((tx) => enqueueSync(tx, w.owner, 'invoice', id, inM(24)));
      });
      const waiting = (await queue()).filter((row) => row.local_id === id);
      expect(waiting).toMatchObject([{ attempts: 0, parked_at: null }]);
      // Free to take at once: nothing waits out the first worker's lease.
      expect(await claimRows(w.owner, 500)).toHaveLength(1);
      await due();
      await run();
      expect((await queue()).filter((row) => row.local_id === id)).toEqual([]);
    },
    WIDE.timeout,
  );

  it(
    'a record queued again while its old send fails starts fresh',
    async () => {
      const id = await sendNewInvoice(w, inM(24), '34.00');
      const row = async () => (await queue()).find((item) => item.local_id === id);
      await w.org.query('update ledger.sync_queue set attempts = 7 where org_id = $1 and local_id = $2', [
        w.org.orgId,
        id,
      ]);
      const late = await slowRun(
        async () => {
          await db.transaction((tx) => enqueueSync(tx, w.owner, 'invoice', id, inM(24)));
        },
        () => new Response('{}', { status: 503 }),
      );
      expect(late).toMatchObject({ failed: 0, parked: 0 });
      expect(await row()).toMatchObject({ attempts: 0, parked_at: null, last_error: null });
      // Free to take at once, and it goes.
      await run();
      expect(await row()).toBeUndefined();
      expect((await objects('invoice')).find((item) => item.local_id === id)).toMatchObject({
        status: 'synced',
      });
    },
    WIDE.timeout,
  );

  it(
    'updates and voids every other document type once, keeping each QuickBooks Id and moving its SyncToken',
    async () => {
      const bk = w.roles.bookkeeper;
      const day = inM(26);
      const moved = inM(27);
      const differences = async () =>
        (await checkParity(w.owner, M)).differences
          .map((row) => [row.remoteName, row.differenceCents])
          .sort();
      // The month already differs on purpose (the bill and transfer entered only in QuickBooks above); nothing here may change that.
      const parityBefore = await differences();
      const remoteOf = async (localType: string, localId: string) => {
        const [row] = await w.org.query<{
          remote_id: string;
          remote_type: string;
          remote_sync_token: string;
          status: string;
          remote_extra: Record<string, { remoteId: string; remoteType: string }>;
        }>(
          'select remote_id, remote_type, remote_sync_token, status, remote_extra from ledger.sync_objects where org_id = $1 and local_type = $2 and local_id = $3',
          [w.org.orgId, localType, localId],
        );
        return row!;
      };
      const remoteRow = (entity: string, id: string) => sandbox.rows(entity).find((row) => row.Id === id)!;

      // One fresh record of every type the first update and void test did not cover.
      const invoice = await sendNewInvoice(w, day, '800.00');
      const creditNote = await createInvoiceDraft(bk, 'credit_note', invoiceInput(w, day, '60.00'));
      await sendInvoice(bk, creditNote, { email: false });
      const payment = await recordPayment(bk, {
        customerId: w.customer,
        receivedOn: day,
        method: 'check',
        reference: '5120',
        amountCents: B(30000),
        depositToAccountId: w.account['1000']!,
        memo: null,
        applications: [{ invoiceId: invoice, amountCents: B(30000) }],
      });
      const loose = await recordPayment(bk, {
        customerId: w.customer,
        receivedOn: day,
        method: 'check',
        reference: '5121',
        amountCents: B(25000),
        depositToAccountId: null,
        memo: null,
        applications: [{ invoiceId: invoice, amountCents: B(10000) }],
      });
      const deposit = await makeDeposit(bk, {
        paymentIds: [loose.id],
        depositedOn: day,
        bankAccountId: w.account['1000']!,
        feeCents: B(100),
        feeAccountId: w.account['6800']!,
        memo: null,
      });
      const refund = await refundCredit(bk, {
        from: { kind: 'payment', id: loose.id },
        amountCents: B(3000),
        refundedOn: day,
        bankAccountId: w.account['1000']!,
        method: 'check',
        reference: null,
        memo: null,
      });
      const writeOff = await writeOffInvoice(bk, {
        invoiceId: invoice,
        amountCents: B(1500),
        date: day,
        accountId: null,
        reason: 'Rounding',
      });
      const bill = await createBill(bk, billInput(w, day, 21000), {
        submit: { approverId: w.roles.approver.userId },
      });
      await approveBill(w.roles.approver, bill.id);
      const vendorCredit = await createBill(bk, billInput(w, day, 2500, 'vendor_credit'), {
        submit: { approverId: w.roles.approver.userId },
      });
      await approveBill(w.roles.approver, vendorCredit.id);
      const expense = async (
        kind: 'card' | 'reimbursement',
        paidFrom: string | null,
        cents: number,
        merchant: string,
      ) => {
        const made = await createExpense(
          w.roles.submitter,
          {
            kind,
            spentOn: day,
            merchant,
            paidFromAccountId: paidFrom,
            amountCents: B(cents),
            memo: null,
            lines: [{ accountId: w.account['5200']!, amountCents: B(cents) }],
          },
          { submit: { approverId: w.roles.approver.userId } },
        );
        await approveExpense(w.roles.approver, made.id);
        return made.id;
      };
      const card = await expense('card', w.account['2100']!, 3210, 'Uline');
      const cash = await expense('card', w.account['1000']!, 1875, 'Post office');
      const ownMoney = await expense('reimbursement', null, 990, 'Tape gun');
      const paidBackExpense = await expense('reimbursement', null, 450, 'Labels');
      const paidBack = await payReimbursements(bk, {
        expenseIds: [paidBackExpense],
        paidOn: day,
        accountId: w.account['1000']!,
        method: 'ach',
        reference: null,
        memo: null,
      });
      const manualNumber = await postManualEntry(bk, {
        date: day,
        memo: 'Reclass supplies',
        lines: [
          { accountId: w.account['6000']!, debitCents: B(4400), creditCents: B(0), memo: null },
          { accountId: w.account['1000']!, debitCents: B(0), creditCents: B(4400), memo: null },
        ],
      });
      const [manualEntry] = await w.org.query<{ id: string }>(
        'select id from ledger.journal_entries where org_id = $1 and number = $2',
        [w.org.orgId, manualNumber],
      );
      const manual = manualEntry!.id;
      await due();
      expect(await run()).toMatchObject({ failed: 0, parked: 0, conflicts: 0 });

      const targets = [
        { localType: 'credit_note', localId: creditNote, entity: 'CreditMemo' },
        { localType: 'payment', localId: payment.id, entity: 'Payment' },
        { localType: 'deposit', localId: deposit, entity: 'Deposit' },
        { localType: 'refund', localId: refund.id, entity: 'JournalEntry' },
        { localType: 'write_off', localId: writeOff.id, entity: 'CreditMemo' },
        { localType: 'bill', localId: bill.id, entity: 'Bill' },
        { localType: 'vendor_credit', localId: vendorCredit.id, entity: 'VendorCredit' },
        { localType: 'expense', localId: card, entity: 'Purchase' },
        { localType: 'expense', localId: cash, entity: 'Purchase' },
        { localType: 'reimbursement', localId: ownMoney, entity: 'JournalEntry' },
        { localType: 'reimbursement_payment', localId: paidBack.id, entity: 'JournalEntry' },
        { localType: 'manual', localId: manual, entity: 'JournalEntry' },
      ] as const;
      const created = new Map<string, { id: string; token: number }>();
      for (const target of targets) {
        const object = await remoteOf(target.localType, target.localId);
        expect(object, `${target.localType} ${target.entity}`).toMatchObject({
          status: 'synced',
          remote_type: target.entity,
        });
        expect(remoteRow(target.entity, object.remote_id).SyncToken).toBe('0');
        created.set(target.localId, { id: object.remote_id, token: Number(object.remote_sync_token) });
      }
      expect(remoteRow('Purchase', created.get(card)!.id).PaymentType).toBe('CreditCard');
      expect(remoteRow('Purchase', created.get(cash)!.id).PaymentType).toBe('Cash');

      // Update, from Ledger where Ledger can change the record: a credit note edited, a payment unapplied.
      const noteDoc = await readInvoiceDocument(w.owner, creditNote);
      await editSentInvoice(bk, creditNote, invoiceInput(w, day, '75.00'), noteDoc.version);
      const [application] = await w.org.query<{ id: string }>(
        'select id from ledger.payment_applications where org_id = $1 and payment_id = $2 and removed_at is null',
        [w.org.orgId, payment.id],
      );
      await removeApplication(bk, application!.id);
      expect(await run()).toMatchObject({ pushed: 2, failed: 0, conflicts: 0 });
      expect(remoteRow('CreditMemo', created.get(creditNote)!.id)).toMatchObject({
        TotalAmt: 75,
        SyncToken: '1',
      });
      const unapplied = remoteRow('Payment', created.get(payment.id)!.id);
      expect(unapplied).toMatchObject({ TotalAmt: 300, SyncToken: '1' });
      expect((unapplied.Line as unknown[] | undefined) ?? []).toEqual([]);

      // Update, for the rest (Ledger changes them only by voiding): someone moves each one's date in
      // QuickBooks, the change feed makes each a conflict, and "Send Ledger's version" updates each in place.
      const rest = targets.filter(
        (target) => target.localType !== 'credit_note' && target.localType !== 'payment',
      );
      const edited = new Map<string, number>();
      for (const target of rest)
        edited.set(
          target.localId,
          Number(
            sandbox.editInQuickBooks(target.entity, created.get(target.localId)!.id, { TxnDate: moved })
              .SyncToken,
          ),
        );
      expect((await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 })).conflicts).toBe(
        rest.length,
      );
      const open = await w.org.query<{ id: string; local_id: string }>(
        `select id, local_id from ledger.remote_changes where org_id = $1 and status = 'open' and kind = 'changed_in_remote'`,
        [w.org.orgId],
      );
      expect(open.map((row) => row.local_id).sort()).toEqual(rest.map((target) => target.localId).sort());
      for (const change of open) await resolveConflict(w.owner, change.id, 'send_ledger');
      expect(await run()).toMatchObject({ pushed: rest.length, failed: 0, conflicts: 0 });
      for (const target of rest) {
        const object = await remoteOf(target.localType, target.localId);
        const row = remoteRow(target.entity, created.get(target.localId)!.id);
        expect(object.remote_id, target.localType).toBe(created.get(target.localId)!.id);
        expect(Number(row.SyncToken), target.localType).toBe(edited.get(target.localId)! + 1);
        expect(Number(object.remote_sync_token), target.localType).toBe(Number(row.SyncToken));
        expect(row.TxnDate, target.localType).toBe(day);
      }
      expect(await differences()).toEqual(parityBefore);

      // Void: each one Ledger can void, voided in Ledger and gone from QuickBooks under the same Id.
      await voidInvoice(bk, creditNote, 'Entered for the wrong customer');
      await reverseWriteOff(w.owner, writeOff.id);
      await voidBill(bk, bill.id, 'Duplicate of an emailed bill');
      await voidBill(bk, vendorCredit.id, 'Vendor sent it twice');
      await voidExpense(bk, card, 'Charged back by the bank');
      await voidExpense(bk, cash, 'Returned for cash');
      await voidReimbursementPayment(bk, paidBack.id, 'Sent to the wrong account');
      await voidExpense(bk, ownMoney, 'Paid by the company card after all');
      const reversalNumber = await reverseManualEntry(bk, manualNumber, day);
      const writeOffFollow = (await remoteOf('write_off', writeOff.id)).remote_extra;
      const journals = sandbox.count('JournalEntry');
      const voidResult = await run();
      expect(voidResult).toMatchObject({ voided: 8, pushed: 1, failed: 0, conflicts: 0 });
      const gone = (entity: string, id: string) =>
        remoteRow(entity, id).status === 'Deleted' || remoteRow(entity, id).Voided === true;
      for (const [localType, localId, entity] of [
        ['credit_note', creditNote, 'CreditMemo'],
        ['write_off', writeOff.id, 'CreditMemo'],
        ['bill', bill.id, 'Bill'],
        ['vendor_credit', vendorCredit.id, 'VendorCredit'],
        ['expense', card, 'Purchase'],
        ['expense', cash, 'Purchase'],
        ['reimbursement_payment', paidBack.id, 'JournalEntry'],
        ['reimbursement', ownMoney, 'JournalEntry'],
      ] as const) {
        const object = await remoteOf(localType, localId);
        expect(object.remote_id, localType).toBe(created.get(localId)!.id);
        expect(gone(entity, object.remote_id), `${localType} is gone from QuickBooks`).toBe(true);
        expect(Number(remoteRow(entity, object.remote_id).SyncToken), localType).toBeGreaterThan(
          edited.get(localId) ?? created.get(localId)!.token,
        );
      }
      // The write off's zero amount Payment went first, so the CreditMemo could go.
      for (const follow of Object.values(writeOffFollow))
        expect(gone(follow.remoteType, follow.remoteId)).toBe(true);
      // A manual entry is undone by a reversing entry on its own date, as in Ledger: the first stays, the reversal is a new JournalEntry.
      expect(remoteRow('JournalEntry', created.get(manual)!.id).status).toBeUndefined();
      expect(sandbox.count('JournalEntry')).toBe(journals - 2 + 1);
      const [reversal] = await w.org.query<{ id: string }>(
        'select id from ledger.journal_entries where org_id = $1 and number = $2',
        [w.org.orgId, reversalNumber],
      );
      const reversed = remoteRow('JournalEntry', (await remoteOf('manual', reversal!.id)).remote_id);
      expect(
        (reversed.Line as { JournalEntryLineDetail: { PostingType: string } }[])
          .map((line) => line.JournalEntryLineDetail.PostingType)
          .sort(),
      ).toEqual(['Credit', 'Debit']);
      // Received payments, deposits and refunds have no void in Ledger (they are unapplied, refunded or
      // matched instead), so the worker never voids them; qbo.test.ts proves the provider's void for each.
      for (const [localType, localId, entity] of [
        ['payment', payment.id, 'Payment'],
        ['deposit', deposit, 'Deposit'],
        ['refund', refund.id, 'JournalEntry'],
      ] as const) {
        expect(gone(entity, (await remoteOf(localType, localId)).remote_id), localType).toBe(false);
      }
      expect(await differences()).toEqual(parityBefore);
    },
    WIDE.timeout,
  );

  it(
    'DB-05: a bring in that fails leaves nothing behind, and two at once make one record',
    async ({ onTestFinished }) => {
      // Dated the month before M (after the start date), so the totals checks of M below are not moved.
      const earlier = (day: number) => `${addMonths(M, -1)}-${String(day).padStart(2, '0')}`;
      // Bringing in an expense sends it to the person who brings it in, so they approve their own here.
      await w.org.query('update ledger.settings set separate_approval = false where org_id = $1', [
        w.org.orgId,
      ]);
      onTestFinished(async () => {
        await w.org.query('update ledger.settings set separate_approval = true where org_id = $1', [
          w.org.orgId,
        ]);
      });
      const customerRemote = (await objects('customer'))[0]!.remote_id!;
      const vendorRemote = (await objects('vendor'))[0]!.remote_id!;
      const revenue = (
        await w.org.query<{ remote_id: string }>(
          `select remote_id from ledger.sync_objects where org_id = $1 and local_type = 'account_item' limit 1`,
          [w.org.orgId],
        )
      )[0]!.remote_id;
      const expenseAccount = (
        await w.org.query<{ remote_id: string }>(
          `select o.remote_id from ledger.sync_objects o join ledger.accounts a on a.org_id = o.org_id and a.id = o.local_id
            where o.org_id = $1 and o.local_type = 'account' and a.type = 'expense' and o.remote_id is not null limit 1`,
          [w.org.orgId],
        )
      )[0]!.remote_id;
      // A customer QuickBooks has and Ledger does not: the bring in makes it, in the same transaction.
      const newCustomer = sandbox.seedParty('Customer', 'Tidewater Supply', null);
      const invoice = sandbox.makeInQuickBooks('Invoice', {
        DocNumber: '1002',
        TxnDate: earlier(21),
        CustomerRef: { value: newCustomer, name: 'Tidewater Supply' },
        Line: [
          {
            DetailType: 'SalesItemLineDetail',
            Amount: 310,
            Description: 'Pallet build',
            SalesItemLineDetail: { ItemRef: { value: revenue }, Qty: 1, UnitPrice: 310 },
          },
        ],
      });
      const bill = sandbox.makeInQuickBooks('Bill', {
        DocNumber: 'X-10',
        TxnDate: earlier(21),
        VendorRef: { value: vendorRemote },
        Line: [
          {
            DetailType: 'AccountBasedExpenseLineDetail',
            Amount: 45,
            AccountBasedExpenseLineDetail: { AccountRef: { value: expenseAccount } },
          },
        ],
      });
      const purchase = sandbox.makeInQuickBooks('Purchase', {
        TxnDate: earlier(21),
        PaymentType: 'CreditCard',
        AccountRef: { value: sandbox.accountId('Checking') },
        Line: [
          {
            DetailType: 'AccountBasedExpenseLineDetail',
            Amount: 18,
            AccountBasedExpenseLineDetail: { AccountRef: { value: expenseAccount } },
          },
        ],
      });
      const payment = sandbox.makeInQuickBooks('Payment', {
        TxnDate: earlier(22),
        CustomerRef: { value: customerRemote },
        TotalAmt: 20,
        Line: [],
      });
      await readRemoteChanges(w.owner, { force: true, settleSeconds: 0 });
      const changeOf = async (remoteType: string, remoteId: unknown) =>
        (
          await w.org.query<{ id: string; status: string; brought_in_id: string | null }>(
            `select id, status, brought_in_id from ledger.remote_changes where org_id = $1 and remote_type = $2 and remote_id = $3 and kind = 'made_in_remote'`,
            [w.org.orgId, remoteType, String(remoteId)],
          )
        )[0]!;
      // Everything a bring in writes, counted.
      const written = async () =>
        (
          await w.org.query<Record<string, number>>(
            `select (select count(*)::int from ledger.invoices where org_id = $1) as invoices,
                    (select count(*)::int from ledger.bills where org_id = $1) as bills,
                    (select count(*)::int from ledger.payments where org_id = $1) as payments,
                    (select count(*)::int from ledger.expenses where org_id = $1) as expenses,
                    (select count(*)::int from ledger.journal_entries where org_id = $1) as entries,
                    (select count(*)::int from ledger.sync_queue where org_id = $1) as queued,
                    (select count(*)::int from ledger.sync_objects where org_id = $1) as objects,
                    (select count(*)::int from ledger.activity where org_id = $1) as activity,
                    (select count(*)::int from core.customers where org_id = $1) as customers`,
            [w.org.orgId],
          )
        )[0]!;
      // The last step (the link to the QuickBooks record) fails, after the record is made and posted.
      const real = sandbox.provider();
      const failsAtTheLink = new Proxy(real, {
        get(target, property, receiver) {
          if (property === 'ownedHashOf')
            return () => {
              throw new Error('forced failure at the link');
            };
          const value: unknown = Reflect.get(target, property, receiver);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
      const made = [
        ['Invoice', invoice.Id, 'invoice'],
        ['Bill', bill.Id, 'bill'],
        ['Purchase', purchase.Id, 'expense'],
        ['Payment', payment.Id, 'payment'],
      ] as const;
      const before = await written();
      for (const [remoteType, remoteId] of made) {
        const change = await changeOf(remoteType, remoteId);
        const failed = await bringIntoLedger(w.owner, change.id, failsAtTheLink).catch(
          (error: unknown) => error,
        );
        expect(String(failed), remoteType).toContain('forced failure at the link');
        expect(await written(), remoteType).toEqual(before);
        expect((await changeOf(remoteType, remoteId)).status, remoteType).toBe('open');
      }
      // A worker tick in between has nothing of theirs to send to QuickBooks as new.
      const postsBefore = sandbox.requests.filter((request) => request.method === 'POST').length;
      await run();
      expect(sandbox.requests.filter((request) => request.method === 'POST').length).toBe(postsBefore);

      // Two clicks at once: one brings it in, the other reads that it is decided.
      const invoiceChange = await changeOf('Invoice', invoice.Id);
      const both = await Promise.allSettled([
        bringIntoLedger(w.owner, invoiceChange.id),
        bringIntoLedger(w.owner, invoiceChange.id),
      ]);
      const won = both.filter((result) => result.status === 'fulfilled');
      const lost = both.filter((result) => result.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(isDomainError(lost[0]!.reason) && lost[0]!.reason.code).toBe('CONFLICT');
      const afterInvoice = await written();
      expect(afterInvoice.invoices).toBe(before.invoices + 1);
      expect(afterInvoice.entries).toBe(before.entries + 1);
      expect(afterInvoice.customers).toBe(before.customers + 1);
      expect(afterInvoice.queued).toBe(before.queued);
      expect((await objects('invoice')).filter((row) => row.remote_id === invoice.Id)).toHaveLength(1);
      expect(await changeOf('Invoice', invoice.Id)).toMatchObject({
        status: 'brought_in',
        brought_in_id: won[0]!.value.localId,
      });

      // The retry of each of the others makes exactly one record, linked, with nothing sent back.
      for (const [remoteType, remoteId, localType] of made.slice(1)) {
        const brought = await bringIntoLedger(w.owner, (await changeOf(remoteType, remoteId)).id);
        expect(brought.localType).toBe(localType);
        expect((await objects(localType)).filter((row) => row.remote_id === remoteId)).toHaveLength(1);
        expect((await changeOf(remoteType, remoteId)).brought_in_id).toBe(brought.localId);
      }
      expect(
        await w.org.query(
          `select e.status from ledger.expenses e join ledger.remote_changes r on r.org_id = e.org_id and r.brought_in_id = e.id
            where e.org_id = $1 and r.remote_type = 'Purchase' and r.remote_id = $2`,
          [w.org.orgId, String(purchase.Id)],
        ),
      ).toEqual([{ status: 'approved' }]);
      const after = await written();
      expect(after).toMatchObject({
        invoices: before.invoices + 1,
        bills: before.bills + 1,
        expenses: before.expenses + 1,
        payments: before.payments + 1,
        queued: before.queued,
      });
      await run();
      expect(sandbox.requests.filter((request) => request.method === 'POST').length).toBe(postsBefore);
    },
    WIDE.timeout,
  );

  it('asks for a new sign in when QuickBooks refuses the refresh, and pauses the queue', async () => {
    sandbox.refuseRefresh = true;
    await w.org.query(
      `update ledger.sync_connections set access_expires_at = now() - interval '1 hour' where org_id = $1`,
      [w.org.orgId],
    );
    await sendNewInvoice(w, inM(25), '30.00');
    const result = await run();
    expect(result.ran).toBe(false);
    const [row] = await w.org.query<{ status: string }>(
      'select status from ledger.sync_connections where org_id = $1',
      [w.org.orgId],
    );
    expect(row!.status).toBe('needs_reconnect');
    sandbox.refuseRefresh = false;
  }, 60_000);

  it(
    'disconnect keeps the mappings; the same company resumes; another waits for the owner to type its name',
    async () => {
      const mapped = (
        await w.org.query<{ n: number }>(
          'select count(*)::int as n from ledger.sync_objects where org_id = $1 and remote_id is not null',
          [w.org.orgId],
        )
      )[0]!.n;
      await connect(w.owner); // reconnect after the refused refresh
      await disconnect(w.owner);
      const [off] = await w.org.query<{
        status: string;
        access_token_enc: string | null;
        mapped_at: string | null;
      }>('select status, access_token_enc, mapped_at from ledger.sync_connections where org_id = $1', [
        w.org.orgId,
      ]);
      expect(off).toMatchObject({ status: 'disconnected', access_token_enc: null });
      expect(off!.mapped_at).not.toBeNull();
      expect(
        (
          await w.org.query<{ n: number }>(
            'select count(*)::int as n from ledger.sync_objects where org_id = $1 and remote_id is not null',
            [w.org.orgId],
          )
        )[0]!.n,
      ).toBe(mapped);
      expect(await connect(w.owner)).toEqual({
        kind: 'connected',
        companyName: 'Sandbox Company US 1',
        resumed: true,
      });
      await run();
      expect(await queue()).toEqual([]);

      const other = new QboSandbox('9130350000000999', 'Another Shop LLC');
      setProviderOverride(other.provider());
      expect(await connect(w.owner, other.realmId)).toEqual({
        kind: 'different_company',
        companyName: 'Another Shop LLC',
        current: 'Sandbox Company US 1',
      });
      const [still] = await w.org.query<{ realm_id: string }>(
        'select realm_id from ledger.sync_connections where org_id = $1',
        [w.org.orgId],
      );
      expect(still!.realm_id).toBe(sandbox.realmId);
      // Leaving the other company aside writes one record, and none when nothing is set aside (F-262).
      await dropPendingCompany(w.owner);
      await dropPendingCompany(w.owner);
      expect(
        await w.org.query(
          `select actor_id, before from ledger.activity where org_id = $1 and verb = 'sync.pending_dropped'`,
          [w.org.orgId],
        ),
      ).toEqual([{ actor_id: w.owner.userId, before: { companyName: 'Another Shop LLC' } }]);
      await connect(w.owner, other.realmId);
      expect((await failure(startFresh(w.roles.admin, 'Another Shop LLC')))?.code).toBe('FORBIDDEN');
      expect((await failure(startFresh(w.owner, 'Another Shop')))?.code).toBe('VALIDATION');
      await startFresh(w.owner, 'another shop llc');
      const [fresh] = await w.org.query<{ realm_id: string; mapped_at: string | null; company_name: string }>(
        'select realm_id, mapped_at, company_name from ledger.sync_connections where org_id = $1',
        [w.org.orgId],
      );
      expect(fresh).toEqual({ realm_id: other.realmId, mapped_at: null, company_name: 'Another Shop LLC' });
      expect(
        (
          await w.org.query<{ n: number }>(
            'select count(*)::int as n from ledger.sync_objects where org_id = $1',
            [w.org.orgId],
          )
        )[0]!.n,
      ).toBe(0);
      const [ext] = await w.org.query<{ refs: Record<string, string> }>(
        'select external_refs as refs from ledger.customer_profiles where org_id = $1 and customer_id = $2',
        [w.org.orgId, w.customer],
      );
      expect(ext!.refs.qbo_customer_id).toBeUndefined();
      setProviderOverride(sandbox.provider());
    },
    WIDE.timeout,
  );
});

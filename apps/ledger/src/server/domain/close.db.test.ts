/**
 * Phase 7, month end close, on the real database with the guard on (docs/ledger/SPEC.md 4.10,
 * 4.11, 13 "7. Close"):
 *   - every document type refuses money changes in a closed month, in the domain and in the
 *     database, checking the OLD and the NEW date, while a later payment still marks an older
 *     invoice paid (and a later bill payment and pay back still settle older bills and expenses);
 *   - months close in order and only the latest reopens (domain and KL010);
 *   - the close checklist blocks until it clears; the accrual posts and reverses (the Apex example)
 *     and is replaced when a reopened month closes again;
 *   - the snapshot matches the live reports for a closed month.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createInvoiceDraft, deleteInvoiceDraft, type InvoiceInput } from '@/server/domain/invoices';
import { editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment, removeApplication } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import { writeOffInvoice } from '@/server/domain/collections';
import { createVendor } from '@/server/domain/vendors';
import { createBill, type BillInput } from '@/server/domain/bills';
import { approveBill } from '@/server/domain/bill-approval';
import { recordBillPayment, voidBillPayment } from '@/server/domain/bill-payments';
import { createExpense, type ExpenseInput } from '@/server/domain/expenses';
import { approveExpense } from '@/server/domain/expense-approval';
import { payReimbursements, voidReimbursementPayment } from '@/server/domain/reimbursements';
import { addBankAccount } from '@/server/domain/bank-settings';
import { recordTransfer, voidTransfer } from '@/server/domain/transfers';
import { postManualEntry } from '@/server/domain/journal';
import { ensureLedgerSetup } from '@/server/domain/setup';
import {
  addCloseTask,
  closeMonth,
  closeMonthView,
  closeOverview,
  reopenMonth,
  clearAccrualReview,
  saveAccrualReview,
  setCloseTaskDone,
  tickCloseStep,
} from '@/server/domain/close';
import { saveCloseTemplate } from '@/server/domain/close-template';
import { trialBalance } from '@/server/domain/reports';
import { balanceSheet, profitAndLoss } from '@/server/domain/financial-statements';
import { agingReport } from '@/server/domain/aging-reads';
import { apAgingReport } from '@/server/domain/payables-reads';
import { isDomainError } from '@/server/errors';
import { addMonths } from '@/lib/calc/close';
import { monthEnd } from '@/lib/calc/accrual';
import { todayInZone } from '@/lib/dates';
import type { LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');
const THIS_MONTH = today.slice(0, 7);
/** Two months back: closed in the lock tests. */
const M = addMonths(THIS_MONTH, -2);
const inM = (day: number) => `${M}-${String(day).padStart(2, '0')}`;

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message };
    throw error;
  }
}

type Role = Exclude<LedgerRole, 'owner' | 'none'>;

interface World {
  org: TestOrg;
  owner: DomainContext;
  roles: Record<Role, DomainContext>;
  account: Record<string, string>;
  customer: string;
  apex: string;
  vendor: string;
  savings: string;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Close Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const roles = {} as Record<Role, DomainContext>;
  for (const role of ['admin', 'bookkeeper', 'approver', 'viewer', 'submitter'] as const) {
    const ctx = await org.member('member', `Close ${role}`);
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
    name: 'Harbor Test Roast',
    billingEmails: ['ap@harbor.example'],
  });
  const apex = await createCustomer(owner, {
    ...profile,
    code: 'APEX',
    name: 'Apex Threads',
    billingEmails: ['ap@apex.example'],
  });
  const vendor = await createVendor(owner, {
    name: 'Ridgeway Close Packaging',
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
  const savingsId = await addBankAccount(owner, { name: 'Savings', kind: 'bank', last4: '7001' });
  const [savings] = await org.query<{ account_id: string }>(
    'select account_id from ledger.bank_accounts where id = $1',
    [savingsId],
  );
  return { org, owner, roles, account, customer, apex, vendor, savings: savings!.account_id };
}

const invoiceInput = (w: World, date: string, price = '1000.00', customerId = w.customer): InvoiceInput => ({
  customerId,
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

const billInput = (w: World, date: string, cents: number): BillInput => ({
  kind: 'bill',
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

const expenseInput = (w: World, date: string, cents: number): ExpenseInput => ({
  kind: 'reimbursement',
  spentOn: date,
  merchant: 'Hardware store',
  paidFromAccountId: null,
  amountCents: B(cents),
  memo: null,
  lines: [{ accountId: w.account['5200']!, amountCents: B(cents) }],
});

/** One of every document dated `date`, all posted. Ids by table. */
async function documentsOn(w: World, date: string) {
  const invoiceId = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, date));
  await sendInvoice(w.roles.bookkeeper, invoiceId, { email: false });
  const paid = await recordPayment(w.roles.bookkeeper, {
    customerId: w.customer,
    receivedOn: date,
    method: 'check',
    reference: null,
    amountCents: B(30000),
    depositToAccountId: w.account['1000']!,
    memo: null,
    applications: [{ invoiceId, amountCents: B(30000) }],
  });
  const loose = await recordPayment(w.roles.bookkeeper, {
    customerId: w.customer,
    receivedOn: date,
    method: 'check',
    reference: null,
    amountCents: B(12000),
    depositToAccountId: null,
    memo: null,
    applications: [],
  });
  const depositId = await makeDeposit(w.roles.bookkeeper, {
    paymentIds: [loose.id],
    depositedOn: date,
    bankAccountId: w.account['1000']!,
    feeCents: B(0),
    feeAccountId: null,
    memo: null,
  });
  const writeOff = await writeOffInvoice(w.roles.bookkeeper, {
    invoiceId,
    amountCents: B(5000),
    date,
    accountId: null,
    reason: 'Small difference',
  });
  const bill = await createBill(w.roles.bookkeeper, billInput(w, date, 40000), {
    submit: { approverId: w.roles.approver.userId },
  });
  await approveBill(w.roles.approver, bill.id);
  const billPayment = await recordBillPayment(w.roles.bookkeeper, {
    vendorId: w.vendor,
    paidOn: date,
    accountId: w.account['1000']!,
    method: 'check',
    reference: null,
    memo: null,
    applications: [{ billId: bill.id, amountCents: B(10000) }],
  });
  const expense = await createExpense(w.roles.submitter, expenseInput(w, date, 1500), {
    submit: { approverId: w.roles.approver.userId },
  });
  await approveExpense(w.roles.approver, expense.id);
  const paidBack = await payReimbursements(w.roles.bookkeeper, {
    expenseIds: [expense.id],
    paidOn: date,
    accountId: w.account['1000']!,
    method: 'ach',
    reference: null,
    memo: null,
  });
  const openExpense = await createExpense(w.roles.submitter, expenseInput(w, date, 1700), {
    submit: { approverId: w.roles.approver.userId },
  });
  await approveExpense(w.roles.approver, openExpense.id);
  const transfer = await recordTransfer(w.roles.bookkeeper, {
    fromAccountId: w.account['1000']!,
    toAccountId: w.savings,
    transferredOn: date,
    amountCents: B(2500),
    memo: 'Move',
  });
  const [application] = await w.org.query<{ id: string }>(
    'select id from ledger.payment_applications where payment_id = $1',
    [paid.id],
  );
  const [billApplication] = await w.org.query<{ id: string }>(
    'select id from ledger.bill_payment_applications where bill_payment_id = $1',
    [billPayment.id],
  );
  return {
    invoices: invoiceId,
    payments: paid.id,
    payment_applications: application!.id,
    write_offs: writeOff.id,
    deposits: depositId,
    bills: bill.id,
    bill_payments: billPayment.id,
    bill_payment_applications: billApplication!.id,
    expenses: expense.id,
    openExpense: openExpense.id,
    reimbursement_payments: paidBack.id,
    transfers: transfer.id,
  };
}

/** Table, its date column and one money column to change. */
const HEADERS: readonly (readonly [string, string, string])[] = [
  ['invoices', 'issue_date', 'total_cents'],
  ['payments', 'received_on', 'amount_cents'],
  ['payment_applications', 'applied_on', 'amount_cents'],
  ['write_offs', 'write_off_date', 'amount_cents'],
  ['deposits', 'deposited_on', 'total_cents'],
  ['bills', 'bill_date', 'total_cents'],
  ['bill_payments', 'paid_on', 'amount_cents'],
  ['bill_payment_applications', 'applied_on', 'amount_cents'],
  ['expenses', 'spent_on', 'amount_cents'],
  ['reimbursement_payments', 'paid_on', 'amount_cents'],
  ['transfers', 'transferred_on', 'amount_cents'],
];

/** Pulse is in this database with the door Ledger closes it through (Pulse migration 0018). */
async function pulseHereIn(org: TestOrg): Promise<boolean> {
  const [row] = await org.query<{ ok: boolean }>(
    "select to_regprocedure('pulse.ledger_set_month(uuid, uuid, date, boolean, text)') is not null as ok",
  );
  return row?.ok === true;
}

describe.skipIf(!ready)('month end close on the database', () => {
  beforeAll(() => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
  });
  afterAll(() => vi.unstubAllEnvs());

  describe('a closed month locks its documents', () => {
    let w: World;
    let closed: Awaited<ReturnType<typeof documentsOn>>;
    let open: Awaited<ReturnType<typeof documentsOn>>;
    const sqlCode = (text: string, values: unknown[]) =>
      w.org.query(text, values).then(
        () => null,
        (error: { code: string }) => error.code,
      );

    beforeAll(async () => {
      w = await makeWorld('close-lock');
      closed = await documentsOn(w, inM(10));
      open = await documentsOn(w, today);
      await w.org.query(
        `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, $2::date, 'closed', now())`,
        [w.org.orgId, `${M}-01`],
      );
    }, 240_000);
    afterAll(async () => w?.org.destroy());

    it('refuses every money change in the domain with the house sentence', async () => {
      const doc = await readInvoiceDocument(w.owner, closed.invoices);
      const refusals = await Promise.all([
        failure(
          editSentInvoice(
            w.roles.bookkeeper,
            closed.invoices,
            invoiceInput(w, inM(10), '900.00'),
            doc.version,
          ),
        ),
        failure(voidInvoice(w.roles.bookkeeper, closed.invoices, 'Wrong customer')),
        failure(
          recordPayment(w.roles.bookkeeper, {
            customerId: w.customer,
            receivedOn: inM(20),
            method: 'check',
            reference: null,
            amountCents: B(100),
            depositToAccountId: w.account['1000']!,
            memo: null,
            applications: [],
          }),
        ),
        failure(voidBillPayment(w.roles.bookkeeper, closed.bill_payments, 'Wrong amount')),
        failure(voidReimbursementPayment(w.roles.bookkeeper, closed.reimbursement_payments, 'Wrong person')),
        failure(voidTransfer(w.roles.bookkeeper, closed.transfers, 'Typed twice')),
        failure(
          postManualEntry(w.roles.bookkeeper, {
            date: inM(28),
            memo: 'Late',
            lines: [
              { accountId: w.account['1000']!, debitCents: B(100), creditCents: B(0), memo: null },
              { accountId: w.account['3000']!, debitCents: B(0), creditCents: B(100), memo: null },
            ],
          }),
        ),
        failure(
          createBill(w.roles.bookkeeper, billInput(w, inM(12), 900), {
            submit: { approverId: w.roles.approver.userId },
          }).then((bill) => approveBill(w.roles.approver, bill.id)),
        ),
      ]);
      for (const refusal of refusals) expect(refusal?.code).toBe('CONFLICT');
      // The edit and the void meet "something is applied" first; every other refusal is the closed month sentence.
      for (const refusal of refusals.slice(2)) expect(refusal?.message).toMatch(/is closed/);
      const [application] = await w.org.query<{ id: string }>(
        'select id from ledger.payment_applications where id = $1',
        [closed.payment_applications],
      );
      expect(await failure(removeApplication(w.roles.bookkeeper, application!.id))).toMatchObject({
        code: 'CONFLICT',
      });
    });

    it.each(HEADERS)(
      'the database refuses %s on its OLD date, its NEW date, a money field and a delete',
      async (table, dateCol, moneyCol) => {
        const closedId = closed[table as keyof typeof closed];
        const openId = open[table as keyof typeof open];
        expect(
          await sqlCode(`update ledger.${table} set ${dateCol} = $2::date where id = $1`, [closedId, today]),
        ).toBe('KL003');
        expect(
          await sqlCode(`update ledger.${table} set ${dateCol} = $2::date where id = $1`, [openId, inM(15)]),
        ).toBe('KL003');
        expect(
          await sqlCode(`update ledger.${table} set ${moneyCol} = ${moneyCol} + 1 where id = $1`, [closedId]),
        ).toBe('KL003');
        expect(await sqlCode(`delete from ledger.${table} where id = $1`, [closedId])).toBe('KL003');
        // A field that is not money stays writable on the closed row.
        expect(
          await sqlCode(`update ledger.${table} set updated_at = now() where id = $1`, [closedId]),
        ).toBeNull();
      },
    );

    it('freezes every line of a posted invoice, bill and expense in a closed month', async () => {
      for (const [table, parent, id] of [
        ['invoice_lines', 'invoice_id', closed.invoices],
        ['bill_lines', 'bill_id', closed.bills],
        ['expense_lines', 'expense_id', closed.expenses],
      ] as const) {
        const [line] = await w.org.query<{ id: string }>(
          `select id from ledger.${table} where ${parent} = $1 limit 1`,
          [id],
        );
        expect(
          await sqlCode(`update ledger.${table} set amount_cents = amount_cents + 1 where id = $1`, [
            line!.id,
          ]),
        ).toBe('KL003');
        expect(await sqlCode(`delete from ledger.${table} where id = $1`, [line!.id])).toBe('KL003');
        expect(
          await sqlCode(
            `insert into ledger.${table} select (jsonb_populate_record(null::ledger.${table}, to_jsonb(l) || jsonb_build_object('id', gen_random_uuid(), 'position', 99))).* from ledger.${table} l where l.id = $1`,
            [line!.id],
          ),
        ).toBe('KL003');
      }
      // A line of an open month's invoice is free (the lines check of 0000 still runs at commit).
      const [line] = await w.org.query<{ id: string }>(
        'select id from ledger.invoice_lines where invoice_id = $1 limit 1',
        [open.invoices],
      );
      expect(
        await sqlCode('update ledger.invoice_lines set description = $2 where id = $1', [
          line!.id,
          'Kitting, rush',
        ]),
      ).toBeNull();
    });

    it('a draft is free in a closed month: it posts nothing until it is sent', async () => {
      const draft = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, inM(25)));
      expect(await failure(sendInvoice(w.roles.bookkeeper, draft, { email: false }))).toMatchObject({
        code: 'CONFLICT',
      });
      expect(await sqlCode(`update ledger.invoices set status = 'sent' where id = $1`, [draft])).toBe(
        'KL003',
      );
      await deleteInvoiceDraft(w.roles.bookkeeper, draft);
    });

    it('a later payment still marks the older invoice paid, and later payments settle older bills and expenses', async () => {
      const before = await readInvoiceDocument(w.owner, closed.invoices);
      await recordPayment(w.roles.bookkeeper, {
        customerId: w.customer,
        receivedOn: today,
        method: 'ach',
        reference: null,
        amountCents: BigInt(before.balanceCents),
        depositToAccountId: w.account['1000']!,
        memo: null,
        applications: [{ invoiceId: closed.invoices, amountCents: BigInt(before.balanceCents) }],
      });
      const after = await readInvoiceDocument(w.owner, closed.invoices);
      expect(after.status).toBe('paid');
      expect(after.balanceCents.toString()).toBe('0');
      expect(after.totalCents.toString()).toBe(before.totalCents.toString());
      await recordBillPayment(w.roles.bookkeeper, {
        vendorId: w.vendor,
        paidOn: today,
        accountId: w.account['1000']!,
        method: 'ach',
        reference: null,
        memo: null,
        applications: [{ billId: closed.bills, amountCents: B(30000) }],
      });
      const [bill] = await w.org.query<{ status: string; balance: string }>(
        'select status, balance_cents::text as balance from ledger.bills where id = $1',
        [closed.bills],
      );
      expect(bill).toEqual({ status: 'paid', balance: '0' });
      await payReimbursements(w.roles.bookkeeper, {
        expenseIds: [closed.openExpense],
        paidOn: today,
        accountId: w.account['1000']!,
        method: 'ach',
        reference: null,
        memo: null,
      });
      const [expense] = await w.org.query<{ status: string }>(
        'select status from ledger.expenses where id = $1',
        [closed.openExpense],
      );
      expect(expense?.status).toBe('paid');
    });
  });

  describe('close, reopen and the snapshot', () => {
    let w: World;
    const last = addMonths(THIS_MONTH, -1);
    const tickWarnings = async (month: string) => {
      for (const step of (await closeMonthView(w.owner, month)).steps)
        if (step.status === 'warning' && !step.ticked) await tickCloseStep(w.owner, month, step.key, true);
    };
    const clearWarnings = async (month: string) => {
      const view = await closeMonthView(w.owner, month);
      for (const step of view.steps)
        if (step.status === 'warning' && !step.ticked) await tickCloseStep(w.owner, month, step.key, true);
      for (const task of view.tasks) if (!task.doneAt) await setCloseTaskDone(w.owner, task.id, true);
    };
    const pulseHere = () => pulseHereIn(w.org);
    const pulsePeriod = async (month: string) =>
      (
        await w.org.query<{ status: string; closed_via: string; snapshot_pending: boolean }>(
          'select status, closed_via, snapshot_pending from pulse.periods where org_id = $1 and period_month = $2::date',
          [w.org.orgId, `${month}-01`],
        )
      )[0] ?? null;

    beforeAll(async () => {
      w = await makeWorld('close-run');
      const a = await createInvoiceDraft(
        w.roles.bookkeeper,
        'invoice',
        invoiceInput(w, inM(5), '9000.00', w.apex),
      );
      await sendInvoice(w.roles.bookkeeper, a, { email: false });
      const b = await createInvoiceDraft(
        w.roles.bookkeeper,
        'invoice',
        invoiceInput(w, `${last}-03`, '1500.00'),
      );
      await sendInvoice(w.roles.bookkeeper, b, { email: false });
      const bill = await createBill(w.roles.bookkeeper, billInput(w, inM(8), 42000), {
        submit: { approverId: w.roles.approver.userId },
      });
      await approveBill(w.roles.approver, bill.id);
    }, 120_000);
    afterAll(async () => w?.org.destroy());

    it('lists the months from the first month with books; the first one closes next', async () => {
      const overview = await closeOverview(w.owner);
      expect(overview.firstMonth).toBe(M);
      expect(overview.next).toBe(M);
      expect(overview.months.map((month) => [month.month, month.state])).toEqual([
        [THIS_MONTH, 'in_progress'],
        [last, 'waiting'],
        [M, 'next'],
      ]);
      expect(overview.nextReadiness?.ready).toBe(false);
    });

    it('blocks on a draft, an unreviewed accrual and an open task; warnings need a tick by name', async () => {
      const draft = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, inM(20)));
      await saveCloseTemplate(w.owner, null, {
        title: 'Send the month pack to the owner',
        ownerId: w.roles.bookkeeper.userId,
        dueDay: 5,
      });
      const view = await closeMonthView(w.owner, M);
      const status = Object.fromEntries(view.steps.map((step) => [step.key, step.status]));
      expect(status).toMatchObject({
        invoices_sent: 'blocked',
        bills_entered: 'done',
        expenses_done: 'done',
        accrual: 'blocked',
        payroll_booked: 'warning',
        sync_clear: 'na',
        wms_billed: 'na',
      });
      expect(['na', 'warning', 'done']).toContain(status.pulse_checks);
      expect(view.tasks).toEqual([
        expect.objectContaining({
          title: 'Send the month pack to the owner',
          ownerId: w.roles.bookkeeper.userId,
          dueDate: `${addMonths(M, 1)}-05`,
          doneAt: null,
        }),
      ]);
      expect(await failure(closeMonth(w.owner, M))).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/cannot close yet.*No draft invoices/),
      });
      // Only someone who closes months ticks a warning; it is stored with their name.
      expect(await failure(tickCloseStep(w.roles.bookkeeper, M, 'payroll_booked', true))).toMatchObject({
        code: 'FORBIDDEN',
      });
      await tickWarnings(M);
      expect(
        (await closeMonthView(w.owner, M)).steps.find((step) => step.key === 'payroll_booked')?.ticked,
      ).toMatchObject({ name: 'Close Owner' });
      await deleteInvoiceDraft(w.roles.bookkeeper, draft);
      // The Apex example: earned 12,500.00, billed 9,000.00, booked 3,500.00.
      const review = {
        rows: [
          { customerId: w.apex, label: 'Apex Threads', earnedCents: B(1_250_000), billedCents: B(900_000) },
        ],
        note: 'From the job sheets',
      };
      await saveAccrualReview(w.owner, M, review);
      // Taking the review back leaves a record, like every use of a sensitive right (F-262).
      await clearAccrualReview(w.owner, M);
      expect(
        await w.org.query(
          `select actor_id, after from ledger.activity where org_id = $1 and verb = 'close.accrual_cleared'`,
          [w.org.orgId],
        ),
      ).toEqual([{ actor_id: w.owner.userId, after: { month: M } }]);
      await saveAccrualReview(w.owner, M, review);
      const task = (await closeMonthView(w.owner, M)).tasks[0]!;
      expect(await failure(closeMonth(w.owner, M))).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/Send the month pack/),
      });
      expect(await failure(setCloseTaskDone(w.roles.viewer, task.id, true))).toMatchObject({
        code: 'FORBIDDEN',
      });
      await setCloseTaskDone(w.roles.bookkeeper, task.id, true);
      expect((await closeMonthView(w.owner, M)).readiness.ready).toBe(true);
    });

    it('months close in order, only after they end, and only by someone who closes months', async () => {
      expect(await failure(closeMonth(w.owner, last))).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/close in order/),
      });
      expect(await failure(closeMonth(w.owner, THIS_MONTH))).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/has not ended/),
      });
      expect(await failure(closeMonth(w.roles.bookkeeper, M))).toMatchObject({ code: 'FORBIDDEN' });
    });

    it('closes the month: books the accrual on the month end, reverses it the next day, and saves a snapshot that matches the live reports', async () => {
      const result = await closeMonth(w.owner, M);
      expect(result.accrualCents).toBe('350000');
      const end = monthEnd(M);
      const entries = await w.org.query<{
        source_type: string;
        entry_date: string;
        debit: string;
        account: string;
      }>(
        `select e.source_type, e.entry_date::text, l.debit_cents::text as debit, a.number as account from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id join ledger.accounts a on a.id = l.account_id
          where e.org_id = $1 and e.source_type in ('accrual', 'accrual_reversal') and l.debit_cents > 0 order by e.entry_date`,
        [w.org.orgId],
      );
      expect(entries).toEqual([
        { source_type: 'accrual', entry_date: end, debit: '350000', account: '1150' },
        { source_type: 'accrual_reversal', entry_date: `${last}-01`, debit: '350000', account: '4950' },
      ]);
      const view = await closeMonthView(w.owner, M);
      expect(view.state).toBe('closed');
      expect(view.closedBy).toBe('Close Owner');
      const snap = view.snapshot!;
      const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
      expect(snap.trialBalance).toEqual(json(await trialBalance(w.owner, end)));
      expect(snap.trialBalance.balanced).toBe(true);
      // Pulse closed in the same transaction, marked as closed by Ledger, its snapshot still to fill.
      if (await pulseHere()) {
        expect(await pulsePeriod(M)).toEqual({
          status: 'closed',
          closed_via: 'ledger',
          snapshot_pending: true,
        });
      }
      expect(snap.profitAndLoss).toEqual(
        json((await profitAndLoss(w.owner, { period: 'month', month: M })).report),
      );
      expect(snap.profitAndLoss.income.lines).toContainEqual(
        expect.objectContaining({ number: '4950', amountCents: '350000' }),
      );
      expect(snap.profitAndLoss.netProfitCents).toBe(String(900_000 + 350_000 - 42_000));
      expect(snap.balanceSheet).toEqual(json(await balanceSheet(w.owner, end)));
      expect(snap.balanceSheet.balanced).toBe(true);
      const ar = await agingReport(w.owner, end);
      const ap = await apAgingReport(w.owner, end);
      expect({ totals: snap.arAging.totals, total: snap.arAging.totalCents }).toEqual({
        totals: ar.totals,
        total: ar.totalCents,
      });
      expect({
        totals: snap.apAging.totals,
        total: snap.apAging.totalCents,
        books: snap.apAging.booksCents,
      }).toEqual({ totals: ap.totals, total: ap.totalCents, books: ap.booksCents });
      // The live reports for the closed month still equal the snapshot after later work.
      const later = await createInvoiceDraft(w.roles.bookkeeper, 'invoice', invoiceInput(w, today, '250.00'));
      await sendInvoice(w.roles.bookkeeper, later, { email: false });
      expect(json(await trialBalance(w.owner, end))).toEqual(snap.trialBalance);
      expect(json(await balanceSheet(w.owner, end))).toEqual(snap.balanceSheet);
      // The database: KL010 refuses to reopen a month while a later one is closed (the domain closes the next first).
      expect((await closeOverview(w.owner)).next).toBe(last);
    });

    it('only the owner reopens, with a reason, and only the latest closed month', async () => {
      await clearWarnings(last);
      await saveAccrualReview(w.owner, last, { rows: [], note: null });
      if (await pulseHere()) {
        // A failure in Pulse undoes Ledger's close: the month stays open in both.
        await w.org.query(
          `create or replace function pulse.test_refuse_close() returns trigger language plpgsql as $$ begin
             if new.org_id = '${w.org.orgId}'::uuid then raise exception 'Pulse refused the close'; end if; return new; end $$`,
        );
        await w.org.query(
          'create trigger test_refuse_close before insert or update on pulse.periods for each row execute function pulse.test_refuse_close()',
        );
        try {
          await expect(closeMonth(w.owner, last)).rejects.toThrow();
        } finally {
          await w.org.query('drop trigger if exists test_refuse_close on pulse.periods');
          await w.org.query('drop function if exists pulse.test_refuse_close()');
        }
        expect((await closeMonthView(w.owner, last)).state).not.toBe('closed');
        expect((await pulsePeriod(last))?.status ?? 'open').toBe('open');
      }
      await closeMonth(w.owner, last);
      expect(await failure(reopenMonth(w.owner, M, 'Fix a bill'))).toMatchObject({
        code: 'CONFLICT',
        message: expect.stringMatching(/latest closed month/),
      });
      expect(
        await w.org
          .query(
            `update ledger.periods set status = 'open', reopened_at = now(), reopen_reason = 'raw' where org_id = $1 and period_month = $2::date`,
            [w.org.orgId, `${M}-01`],
          )
          .then(
            () => null,
            (error: { code: string }) => error.code,
          ),
      ).toBe('KL010');
      expect(await failure(reopenMonth(w.roles.admin, last, 'A reason'))).toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await failure(reopenMonth(w.owner, last, ''))).toMatchObject({ code: 'VALIDATION' });
      await reopenMonth(w.owner, last, 'A bill came in late');
      const reopened = await closeMonthView(w.owner, last);
      expect(reopened).toMatchObject({
        state: 'next',
        reopenReason: 'A bill came in late',
        reopenedBy: 'Close Owner',
      });
      expect(reopened.accrual).toBeNull();
      const [activity] = await w.org.query<{ meta: { reason: string } }>(
        `select meta from ledger.activity where org_id = $1 and verb = 'period.reopened'`,
        [w.org.orgId],
      );
      expect(activity?.meta.reason).toBe('A bill came in late');
      if (await pulseHere()) {
        // Pulse opened with it, and its activity says why.
        expect((await pulsePeriod(last))?.status).toBe('open');
        const [pulseActivity] = await w.org.query<{ after: { reopenReason: string } }>(
          `select after from pulse.activity where org_id = $1 and verb = 'period.reopened' order by created_at desc limit 1`,
          [w.org.orgId],
        );
        expect(pulseActivity?.after.reopenReason).toBe('A bill came in late');
      }
    });

    it('reclosing a reopened month replaces its accrual: the old one is reversed and the new one booked', async () => {
      await reopenMonth(w.owner, M, 'Apex hours were short');
      expect(
        await failure(addCloseTask(w.owner, M, { title: 'Check Apex hours', ownerId: null, dueDate: null })),
      ).toBeNull();
      const view = await closeMonthView(w.owner, M);
      for (const task of view.tasks) if (!task.doneAt) await setCloseTaskDone(w.owner, task.id, true);
      await clearWarnings(M);
      await saveAccrualReview(w.owner, M, {
        rows: [
          { customerId: w.apex, label: 'Apex Threads', earnedCents: B(1_300_000), billedCents: B(900_000) },
        ],
        note: null,
      });
      await closeMonth(w.owner, M);
      const balance = async (date: string) =>
        (
          await w.org.query<{ net: string }>(
            `select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = $1 and a.number = '1150' and l.entry_date <= $2::date`,
            [w.org.orgId, date],
          )
        )[0]!.net;
      expect(await balance(monthEnd(M))).toBe('400000');
      expect(await balance(`${last}-01`)).toBe('0');
      const accruals = await w.org.query<{ total: string; replaced: boolean }>(
        'select total_cents::text as total, replaced_at is not null as replaced from ledger.accruals where org_id = $1 order by created_at',
        [w.org.orgId],
      );
      expect(
        accruals
          .filter((row) => !row.replaced)
          .map((row) => row.total)
          .sort(),
      ).toEqual(['0', '400000']);
      expect(accruals.filter((row) => row.replaced).map((row) => row.total)).toEqual(['350000']);
      const tb = await trialBalance(w.owner, today);
      expect(tb.balanced).toBe(true);
    });
  });

  describe('with Pulse view only (CR-4, F-127)', () => {
    let w: World;
    const last = addMonths(THIS_MONTH, -1);
    const pulsePeriod = async (month: string) =>
      (
        await w.org.query<{ status: string; closed_via: string | null }>(
          'select status, closed_via from pulse.periods where org_id = $1 and period_month = $2::date',
          [w.org.orgId, `${month}-01`],
        )
      )[0] ?? null;
    /** Pulse's entitlement row: a trial that ended yesterday is view only, an active plan is full. */
    const setPulse = async (status: 'trialing' | 'active') => {
      await w.org.query(`delete from core.entitlements where org_id = $1 and module = 'pulse'`, [
        w.org.orgId,
      ]);
      await w.org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'pulse', $2, $3, case when $2 = 'trialing' then now() - interval '1 day' end)`,
        [w.org.orgId, status, status === 'trialing' ? 'trial' : 'manual'],
      );
      const { clearEntitlementsCache } = await import('@kitstak/entitlements');
      clearEntitlementsCache();
    };
    const readyToClose = async (month: string) => {
      const view = await closeMonthView(w.owner, month);
      for (const step of view.steps)
        if (step.status === 'warning' && !step.ticked) await tickCloseStep(w.owner, month, step.key, true);
      for (const task of view.tasks) if (!task.doneAt) await setCloseTaskDone(w.owner, task.id, true);
      await saveAccrualReview(w.owner, month, { rows: [], note: null });
    };

    beforeAll(async () => {
      w = await makeWorld('close-pulse-view-only');
      const invoice = await createInvoiceDraft(
        w.roles.bookkeeper,
        'invoice',
        invoiceInput(w, inM(4), '700.00'),
      );
      await sendInvoice(w.roles.bookkeeper, invoice, { email: false });
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    }, 120_000);
    afterAll(async () => {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      const { clearEntitlementsCache } = await import('@kitstak/entitlements');
      clearEntitlementsCache();
      await w?.org.destroy();
    });

    it('closes the month in Ledger alone and leaves the Pulse month as it is', async () => {
      await setPulse('trialing');
      const step = (await closeMonthView(w.owner, M)).steps.find((s) => s.key === 'pulse_checks');
      expect(step).toMatchObject({ status: 'na', summary: expect.stringMatching(/view only.*Ledger alone/) });
      await readyToClose(M);
      await closeMonth(w.owner, M);
      expect((await closeMonthView(w.owner, M)).state).toBe('closed');
      if (await pulseHereIn(w.org)) expect((await pulsePeriod(M))?.status ?? 'open').toBe('open');
    });

    it('with Pulse at full access again, the next close locks the Pulse month too', async () => {
      await setPulse('active');
      const step = (await closeMonthView(w.owner, last)).steps.find((s) => s.key === 'pulse_checks');
      expect(step?.summary).not.toMatch(/view only/);
      await readyToClose(last);
      await closeMonth(w.owner, last);
      if (await pulseHereIn(w.org))
        expect(await pulsePeriod(last)).toMatchObject({ status: 'closed', closed_via: 'ledger' });
    });
  });
});

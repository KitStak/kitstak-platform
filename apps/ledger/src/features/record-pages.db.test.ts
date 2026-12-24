/**
 * DYN-19 for Ledger, on the database: every page with a record in its address, opened from its own
 * `page.tsx` by every role. Only the signed in person is stubbed. The role, the read and the page are the
 * real ones, and the test looks through everything the page returns for the record's own values.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import type { DomainContext } from '@/server/domain/_shared';
import { addBankAccount } from '@/server/domain/bank-settings';
import { createBill } from '@/server/domain/bills';
import { addCloseTask } from '@/server/domain/close';
import { createCustomer } from '@/server/domain/customers';
import { createEstimate, sendEstimate } from '@/server/domain/estimates';
import { createExpense } from '@/server/domain/expenses';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { postManualEntry } from '@/server/domain/journal';
import { recordPayment } from '@/server/domain/payments';
import { saveRecurring } from '@/server/domain/recurring';
import { saveRecurringBill } from '@/server/domain/recurring-bills';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { checkSetupImport } from '@/server/domain/setup-import';
import { createVendor } from '@/server/domain/vendors';
import { todayInZone } from '@/lib/dates';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { openPage, pagesWithAddress, signedIn } from '@/test/pages';

const request = vi.hoisted(() => ({ context: null as unknown }));
vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requirePageContext: async () => request.context,
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

const PEOPLE = ['owner', 'bookkeeper', 'viewer', 'approver', 'otherApprover', 'submitter', 'none'] as const;
type Person = (typeof PEOPLE)[number];

interface RecordPage {
  /** The right the page needs. */
  readonly right: string;
  /** Who opens the record. Everyone else gets nothing of it. */
  readonly opens: readonly Person[];
  /** Who has the page but not this record: they are told it is not there. The rest get the no access screen. */
  readonly notTheirs?: readonly Person[];
  /** The address of the record, once it is made. */
  readonly params: () => Record<string, string>;
  /** The same address naming a record that does not exist. */
  readonly missing: Record<string, string>;
  /** Values of the record that must not be sent. */
  readonly secrets: readonly string[];
  /** The address picks from a list in code, so an unknown one is not found for everyone, right or no right. */
  readonly fromList?: true;
  /** Other ways to open the page. */
  readonly queries?: readonly Record<string, string>[];
}

const NOWHERE = randomUUID();
const made: Record<string, string> = {};
const today = todayInZone('UTC');
const month = today.slice(0, 7);
const MONEY: readonly Person[] = ['owner', 'bookkeeper', 'viewer'];

const RECORD_PAGES: Readonly<Record<string, RecordPage>> = {
  '(app)/bank/[accountId]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ accountId: made.bank! }),
    missing: { accountId: NOWHERE },
    secrets: ['Quiet Reserve Account'],
  },
  '(app)/bank/[accountId]/reconcile/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ accountId: made.bank! }),
    missing: { accountId: NOWHERE },
    secrets: ['Quiet Reserve Account'],
  },
  '(app)/bills/[ref]/page.tsx': {
    right: 'ap:read, or ap:queue for a bill sent to the person',
    opens: ['owner', 'bookkeeper', 'viewer', 'approver'],
    notTheirs: ['otherApprover'],
    params: () => ({ ref: made.bill! }),
    missing: { ref: 'BILL-999999' },
    secrets: ['Halvorsen Freight', 'Rush pallets', 'HF-90210', '7654321'],
    queries: [{}, { edit: '1' }],
  },
  '(app)/bills/recurring/[id]/page.tsx': {
    right: 'ap:read',
    opens: MONEY,
    params: () => ({ id: made.recurringBill! }),
    missing: { id: NOWHERE },
    secrets: ['Cold storage rent'],
  },
  '(app)/close/[month]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ month }),
    missing: { month: '2999-01' },
    secrets: ['Chase the Harbor accrual'],
  },
  '(app)/customers/[id]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ id: made.customer! }),
    missing: { id: NOWHERE },
    secrets: ['Hidden Harbor Foods', 'ap@hidden-harbor.example'],
  },
  '(app)/expenses/[id]/page.tsx': {
    right: 'ap:read, or the expense is their own or sent to them',
    opens: ['owner', 'bookkeeper', 'viewer', 'approver'],
    notTheirs: ['otherApprover', 'submitter'],
    params: () => ({ id: made.expense! }),
    missing: { id: 'EXP-999999' },
    secrets: ['Marlow Hardware', 'Lock for cage four'],
    queries: [{}, { edit: '1' }],
  },
  '(app)/import/[batchId]/page.tsx': {
    right: 'import:run',
    opens: ['owner', 'bookkeeper'],
    params: () => ({ batchId: made.batch! }),
    missing: { batchId: NOWHERE },
    secrets: ['quiet-customers.csv', 'ORCHARD-QUIET'],
  },
  '(app)/invoices/[ref]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ ref: made.invoice! }),
    missing: { ref: 'INV-999999' },
    secrets: ['Hidden Harbor Foods', 'Winter storage run', 'PO-55180'],
    queries: [{}, { edit: '1' }],
  },
  '(app)/invoices/estimates/[ref]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ ref: made.estimate! }),
    missing: { ref: 'EST-999999' },
    secrets: ['Hidden Harbor Foods', 'Spring kitting offer'],
  },
  '(app)/invoices/recurring/[id]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ id: made.recurring! }),
    missing: { id: NOWHERE },
    secrets: ['Harbor monthly storage'],
  },
  '(app)/journal/[number]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ number: made.entry! }),
    missing: { number: 'JE-999999' },
    secrets: ['Settle the quiet claim'],
  },
  '(app)/payments/[id]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ id: made.payment! }),
    missing: { id: 'PAY-999999' },
    secrets: ['Hidden Harbor Foods', 'CHECK-77120'],
  },
  '(app)/reports/[slug]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ slug: 'general-ledger' }),
    missing: { slug: 'no-such-report' },
    fromList: true,
    secrets: ['Settle the quiet claim'],
  },
  '(app)/settings/[section]/page.tsx': {
    right: 'money:read',
    opens: MONEY,
    params: () => ({ section: 'people' }),
    missing: { section: 'no-such-section' },
    fromList: true,
    secrets: ['Olive Owner'],
  },
  '(app)/vendors/[id]/page.tsx': {
    right: 'ap:read',
    opens: MONEY,
    params: () => ({ id: made.vendor! }),
    missing: { id: NOWHERE },
    secrets: ['Halvorsen Freight', 'billing@halvorsen.example'],
  },
};

/** The public links: no sign in and no role, the token in the address is the right. */
const LINK_PAGES: Readonly<Record<string, { token: () => string; secrets: readonly string[] }>> = {
  'e/[token]/page.tsx': {
    token: () => made.estimateToken!,
    secrets: ['Hidden Harbor Foods', 'Spring kitting offer'],
  },
  'i/[token]/page.tsx': {
    token: () => made.invoiceToken!,
    secrets: ['Hidden Harbor Foods', 'Winter storage run'],
  },
};

const notFound = { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' };

describe('Ledger pages with a record in the address (DYN-19)', () => {
  it('are all in one of the two tables', () => {
    expect(pagesWithAddress()).toEqual([...Object.keys(RECORD_PAGES), ...Object.keys(LINK_PAGES)].sort());
  });
});

describe.skipIf(!ready)('Ledger record pages by role (DYN-19)', { timeout: 60_000 }, () => {
  let org: TestOrg;
  const people = {} as Record<Person, DomainContext>;

  beforeAll(async () => {
    org = await createTestOrg('ledger-record-pages');
    people.owner = await org.member('owner', 'Olive Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    for (const who of PEOPLE.slice(1)) {
      people[who] = await org.member('member', `Test ${who}`);
      if (who === 'none') continue;
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        people[who].userId,
        who === 'otherApprover' ? 'approver' : who,
      ]);
    }
    const accounts = await org.query<{ id: string; number: string }>(
      'select id, number from ledger.accounts where org_id = $1',
      [org.orgId],
    );
    const account = (number: string) => accounts.find((row) => row.number === number)!.id;
    const { owner, bookkeeper, approver } = people;

    made.customer = await createCustomer(owner, {
      code: 'HARBOR',
      name: 'Hidden Harbor Foods',
      billingEmails: ['ap@hidden-harbor.example'],
      phone: null,
      billingContactName: null,
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    });
    made.vendor = await createVendor(owner, {
      name: 'Halvorsen Freight',
      kinds: ['supplier'],
      email: 'billing@halvorsen.example',
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: account('5200'),
      tracks1099: false,
      w9OnFile: false,
    });
    made.bank = await addBankAccount(owner, { name: 'Quiet Reserve Account', kind: 'bank', last4: null });

    const sale = (description: string) => ({
      customerId: made.customer!,
      issueDate: today,
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description,
          quantity: '1',
          unitPrice: '125.0000',
          accountId: account('4100'),
          taxRateId: null,
          serviceDate: null,
        },
      ],
    });
    const monthly = {
      cadence: 'monthly',
      weekday: null,
      dayOfMonth: 1,
      lastDay: false,
      monthOfQuarter: null,
      startDate: today,
      endDate: null,
      termsId: null,
      memo: null,
    } as const;
    const invoice = await createInvoiceDraft(bookkeeper, 'invoice', {
      ...sale('Winter storage run'),
      poNumber: 'PO-55180',
      termsId: null,
      dueDate: null,
    });
    // Sending puts the email in the outbox only: nothing here delivers it.
    const sentInvoice = await sendInvoice(bookkeeper, invoice, { email: true });
    made.invoice = sentInvoice.number;
    made.invoiceToken = sentInvoice.token;
    const estimate = await createEstimate(bookkeeper, { ...sale('Spring kitting offer'), expiresOn: null });
    const sentEstimate = await sendEstimate(bookkeeper, estimate, { email: true });
    made.estimate = sentEstimate.number;
    made.estimateToken = sentEstimate.token!;
    made.recurring = await saveRecurring(
      bookkeeper,
      null,
      {
        ...monthly,
        customerId: made.customer,
        name: 'Harbor monthly storage',
        lines: sale('Storage').lines,
      },
      null,
    );
    made.recurringBill = await saveRecurringBill(
      bookkeeper,
      null,
      {
        ...monthly,
        vendorId: made.vendor,
        name: 'Cold storage rent',
        lines: [
          { description: 'Lease on dock nine', accountId: account('5200'), amountCents: BigInt(250_000) },
        ],
      },
      null,
    );
    const bill = await createBill(
      bookkeeper,
      {
        kind: 'bill',
        vendorId: made.vendor,
        vendorRef: 'HF-90210',
        billDate: today,
        dueDate: null,
        termsId: null,
        memo: 'Rush pallets',
        lines: [
          {
            description: 'Pallets',
            accountId: account('5200'),
            quantity: null,
            unitPrice: null,
            amountCents: BigInt(7_654_321),
          },
        ],
      },
      { submit: { approverId: approver.userId } },
    );
    made.bill = bill.number;
    const expense = await createExpense(
      bookkeeper,
      {
        kind: 'reimbursement',
        spentOn: today,
        merchant: 'Marlow Hardware',
        paidFromAccountId: null,
        amountCents: BigInt(1_999),
        memo: 'Lock for cage four',
        lines: [{ accountId: account('5200'), amountCents: BigInt(1_999) }],
      },
      { submit: { approverId: approver.userId } },
    );
    made.expense = expense.number;
    const payment = await recordPayment(bookkeeper, {
      customerId: made.customer,
      receivedOn: today,
      method: 'check',
      reference: 'CHECK-77120',
      amountCents: BigInt(50_000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    made.payment = payment.number;
    made.entry = await postManualEntry(owner, {
      date: today,
      memo: 'Settle the quiet claim',
      lines: [
        { accountId: account('5200'), debitCents: BigInt(900), creditCents: BigInt(0), memo: null },
        { accountId: account('4100'), debitCents: BigInt(0), creditCents: BigInt(900), memo: null },
      ],
    });
    const batch = await checkSetupImport(owner, {
      stream: 'customers',
      fileName: 'quiet-customers.csv',
      text: 'customer_code,name\nORCHARD-QUIET,Imported Orchard\n',
    });
    made.batch = batch.batchId;
    await addCloseTask(owner, month, { title: 'Chase the Harbor accrual', ownerId: null, dueDate: null });
  }, 180_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const open = (
    file: string,
    who: Person,
    params: Record<string, string>,
    query?: Record<string, string>,
  ) => {
    request.context = signedIn(people[who]);
    return openPage(file, params, query);
  };

  describe.each(Object.entries(RECORD_PAGES))('%s', (file, page) => {
    const notTheirs = page.notTheirs ?? [];
    const blocked = PEOPLE.filter((who) => !page.opens.includes(who) && !notTheirs.includes(who));

    it.each(page.opens)(`opens the record for the %s (${page.right})`, async (who) => {
      const sent = await open(file, who, page.params());
      for (const value of page.secrets) expect(sent.text).toContain(value);
    });

    it.each(blocked)('shows the %s the no access screen and nothing of the record', async (who) => {
      const missing = page.fromList ? null : await open(file, who, page.missing);
      for (const query of page.queries ?? [{}]) {
        const sent = await open(file, who, page.params(), query);
        expect(sent.screen).toBe('PageBlocked');
        for (const value of page.secrets) expect(sent.text).not.toContain(value);
        // The same answer as for a record that does not exist, so the address tells them nothing.
        if (missing) expect(sent).toEqual(missing);
      }
    });

    if (notTheirs.length > 0)
      it.each(notTheirs)('answers the %s, who the record is not for, with not found', async (who) => {
        for (const query of page.queries ?? [{}])
          await expect(open(file, who, page.params(), query)).rejects.toMatchObject(notFound);
      });

    it('answers a record that does not exist with not found', async () => {
      const asking = page.fromList ? PEOPLE : [...page.opens, ...notTheirs];
      for (const who of asking) await expect(open(file, who, page.missing)).rejects.toMatchObject(notFound);
    });
  });

  it.each(Object.entries(LINK_PAGES))('%s opens with its token only', async (file, page) => {
    const sent = await openPage(file, { token: page.token() });
    for (const value of page.secrets) expect(sent.text).toContain(value);
    const unknown = await openPage(file, { token: 'not-a-real-token-at-all-0000' });
    expect(unknown.text).toContain('This link does not open');
    for (const value of page.secrets) expect(unknown.text).not.toContain(value);
  });
});

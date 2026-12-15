/**
 * Polish round 2 on the real database with the guard on:
 *   - estimates: EST number on send, a no login link the customer accepts from, nothing posted,
 *     "Turn into invoice" copies the lines and links both ways, an expired one cannot be accepted;
 *   - a discount is a negative line on Credits and discounts, before tax;
 *   - a received payment and a deposit can be voided with a reason, a reversing entry and an audit
 *     row; a payment on a deposit waits for the deposit; a voided deposit sends its payments back;
 *   - a recurring invoice that sends itself, and one whose send fails keeps its draft and says so;
 *   - invoice files go with the email only when ticked.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createInvoiceDraft } from '@/server/domain/invoices';
import { sendInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { recordPayment, voidPayment } from '@/server/domain/payments';
import { makeDeposit, voidDeposit } from '@/server/domain/deposits';
import {
  createEstimate,
  decideEstimate,
  sendEstimate,
  turnEstimateIntoInvoice,
  updateEstimate,
} from '@/server/domain/estimates';
import { decidePublicEstimate, openPublicEstimate } from '@/server/domain/estimate-links';
import { getEstimateDetail, listEstimates } from '@/server/domain/estimate-reads';
import {
  listInvoiceFiles,
  readAttachment,
  removeInvoiceFile,
  setInvoiceFileSend,
  uploadInvoiceFile,
} from '@/server/domain/attachments';
import { runRecurringNow, saveRecurring } from '@/server/domain/recurring';
import { trialBalance } from '@/server/domain/reports';
import { createTaxRate } from '@/server/domain/tax-rates';
import { isDomainError } from '@/server/errors';
import { todayInZone } from '@/lib/dates';
import type { InvoiceInput } from './invoices';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message };
    throw error;
  }
}

interface World {
  org: TestOrg;
  owner: DomainContext;
  account: Record<string, string>;
  customer: string;
  taxRate: string;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Round Two Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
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
    name: 'Harbor Round Two',
    billingEmails: ['ap@harbor.example'],
  });
  const taxRate = await createTaxRate(owner, {
    name: 'Round two 8%',
    rateMillionths: 80_000,
    accountId: null,
    agency: null,
  });
  return { org, owner, account, customer, taxRate };
}

const line = (w: World, price: string, taxed = false) => ({
  itemId: null,
  description: `Kitting ${price}`,
  quantity: '1',
  unitPrice: price,
  accountId: w.account['4000']!,
  taxRateId: taxed ? w.taxRate : null,
  serviceDate: null,
});

const invoiceInput = (w: World, lines = [line(w, '1000.00')]): InvoiceInput => ({
  customerId: w.customer,
  issueDate: today,
  termsId: null,
  dueDate: null,
  poNumber: null,
  memo: null,
  internalNote: null,
  lines,
});

const entryCount = async (w: World): Promise<number> =>
  (
    await w.org.query<{ n: number }>(
      'select count(*)::int as n from ledger.journal_entries where org_id = $1',
      [w.org.orgId],
    )
  )[0]!.n;

const balance = async (w: World, number: string): Promise<bigint> => {
  const row = (await trialBalance(w.owner, today)).rows.find((entry) => entry.number === number);
  return B(row?.debitCents ?? '0') - B(row?.creditCents ?? '0');
};

describe.skipIf(!ready)('estimates', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round2-estimates');
  });
  afterAll(async () => w?.org.destroy());

  it('takes its EST number on send, posts nothing, and the customer accepts it from the link', async () => {
    const before = await entryCount(w);
    const id = await createEstimate(w.owner, {
      customerId: w.customer,
      issueDate: today,
      expiresOn: null,
      poNumber: 'PO-77',
      memo: 'Holiday kits',
      internalNote: null,
      lines: [line(w, '1200.00'), line(w, '300.00')],
    });
    const draft = await getEstimateDetail(w.owner, id);
    expect(draft?.doc.number).toBeNull();
    expect(draft?.doc.totalCents).toBe('150000');

    const sent = await sendEstimate(w.owner, id, { email: true, message: 'Thanks for asking.' });
    expect(sent.number).toMatch(/^EST-\d+$/);
    expect(sent.emailId).not.toBeNull();
    const [email] = await w.org.query<{ kind: string; subject: string; message: string | null }>(
      'select kind, subject, message from ledger.emails where id = $1',
      [sent.emailId],
    );
    expect(email).toMatchObject({ kind: 'estimate', message: 'Thanks for asking.' });
    expect(email!.subject).toContain(sent.number);
    expect(await entryCount(w)).toBe(before);

    const opened = await openPublicEstimate(sent.token!, 'page');
    expect(opened?.canDecide).toBe(true);
    expect(opened?.doc.memo).toBe('Holiday kits');
    expect(
      await failure(decidePublicEstimate(sent.token!, { decision: 'accepted', name: ' ', note: null })),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(
      await decidePublicEstimate(sent.token!, {
        decision: 'accepted',
        name: 'Dana at Harbor',
        note: 'Go ahead',
      }),
    ).toBe('accepted');
    expect(
      await failure(decidePublicEstimate(sent.token!, { decision: 'declined', name: 'Dana', note: null })),
    ).toMatchObject({ code: 'CONFLICT' });

    const after = await getEstimateDetail(w.owner, sent.number);
    expect(after).toMatchObject({ shown: 'accepted' });
    expect(after?.doc.decidedName).toBe('Dana at Harbor');
    expect(
      after?.timeline.some((event) => event.verb === 'estimate.accepted' && event.actorKind === 'customer'),
    ).toBe(true);
    expect(await entryCount(w)).toBe(before);
  });

  it('turns into a draft invoice with the same lines, linked both ways, and only once', async () => {
    const id = await createEstimate(w.owner, {
      customerId: w.customer,
      issueDate: today,
      expiresOn: null,
      poNumber: null,
      memo: 'Two lines',
      internalNote: null,
      lines: [line(w, '400.00'), line(w, '250.50', true)],
    });
    await sendEstimate(w.owner, id, { email: false });
    const before = await entryCount(w);
    const invoiceId = await turnEstimateIntoInvoice(w.owner, id, today);
    expect(await turnEstimateIntoInvoice(w.owner, id, today)).toBe(invoiceId);
    const invoice = await readInvoiceDocument(w.owner, invoiceId);
    const estimate = await getEstimateDetail(w.owner, id);
    expect(invoice.status).toBe('draft');
    expect(invoice.lines.map((row) => [row.description, row.amountCents])).toEqual(
      estimate!.doc.lines.map((row) => [row.description, row.amountCents]),
    );
    expect(invoice.totalCents).toBe(estimate!.doc.totalCents);
    expect(invoice.memo).toBe('Two lines');
    expect(estimate).toMatchObject({ shown: 'invoiced' });
    expect(estimate!.doc.invoiceId).toBe(invoiceId);
    expect(await entryCount(w)).toBe(before);
    expect(
      await failure(
        updateEstimate(
          w.owner,
          id,
          {
            customerId: w.customer,
            issueDate: today,
            expiresOn: null,
            poNumber: null,
            memo: null,
            internalNote: null,
            lines: [line(w, '1.00')],
          },
          estimate!.doc.version,
        ),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('shows a sent estimate past its good until date as expired, and the link no longer accepts it', async () => {
    const id = await createEstimate(w.owner, {
      customerId: w.customer,
      issueDate: '2026-01-05',
      expiresOn: '2026-01-31',
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [line(w, '99.00')],
    });
    const sent = await sendEstimate(w.owner, id, { email: true });
    expect((await getEstimateDetail(w.owner, id))?.shown).toBe(today > '2026-01-31' ? 'expired' : 'sent');
    if (today > '2026-01-31') {
      expect((await openPublicEstimate(sent.token!, 'page'))?.canDecide).toBe(false);
      expect(
        await failure(decidePublicEstimate(sent.token!, { decision: 'accepted', name: 'Late', note: null })),
      ).toMatchObject({ code: 'CONFLICT' });
      const { counts } = await listEstimates(w.owner, 'closed');
      expect(counts.closed).toBeGreaterThanOrEqual(2);
    }
    await decideEstimate(w.owner, id, 'accepted', 'Said yes on the phone');
    expect((await getEstimateDetail(w.owner, id))?.shown).toBe('accepted');
  });

  it('refuses a good until date before the estimate date and a bad link', async () => {
    expect(
      await failure(
        createEstimate(w.owner, {
          customerId: w.customer,
          issueDate: today,
          expiresOn: '2020-01-01',
          poNumber: null,
          memo: null,
          internalNote: null,
          lines: [line(w, '1.00')],
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(await openPublicEstimate('not-a-real-token-at-all-0000', 'page')).toBeNull();
  });
});

describe.skipIf(!ready)('invoice discount (4.5.4)', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round2-discount');
  });
  afterAll(async () => w?.org.destroy());

  it('posts the discount to Credits and discounts before tax, and the PDF shows it', async () => {
    const id = await createInvoiceDraft(w.owner, 'invoice', {
      ...invoiceInput(w, [line(w, '1000.00', true), line(w, '500.00')]),
      discount: { kind: 'percent', value: '10' },
    });
    await sendInvoice(w.owner, id, { email: false });
    const doc = await readInvoiceDocument(w.owner, id);
    expect(doc.discount).toMatchObject({
      label: 'Discount (10%)',
      amountCents: '-15000',
      itemsSubtotalCents: '150000',
    });
    expect(doc.lines).toHaveLength(2);
    expect(doc.subtotalCents).toBe('135000');
    const taxed = doc.taxByRate[0];
    if (taxed) expect(taxed.baseCents).toBe('90000');
    const [contra] = await w.org.query<{ number: string }>(
      `select number from ledger.accounts where org_id = $1 and type = 'revenue' and is_contra order by number limit 1`,
      [w.org.orgId],
    );
    expect(await balance(w, contra!.number)).toBe(B(15000));
  });

  it('refuses a discount above the subtotal', async () => {
    expect(
      await failure(
        createInvoiceDraft(w.owner, 'invoice', {
          ...invoiceInput(w),
          discount: { kind: 'amount', value: '5000' },
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
  });
});

describe.skipIf(!ready)('voiding money received', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round2-voids');
    vi.stubEnv('KITSTAK_INVOICE_PREVIEW_ORG', w.org.orgId);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await w?.org.destroy();
  });

  it('voids a payment with a reason: the invoice is owed again and the entry is reversed', async () => {
    const invoiceId = await createInvoiceDraft(w.owner, 'invoice', invoiceInput(w));
    await sendInvoice(w.owner, invoiceId, { email: false });
    const ar = await balance(w, '1200');
    const payment = await recordPayment(w.owner, {
      customerId: w.customer,
      receivedOn: today,
      method: 'check',
      reference: '501',
      amountCents: B(100000),
      depositToAccountId: w.account['1000']!,
      memo: null,
      applications: [{ invoiceId, amountCents: B(100000) }],
    });
    expect((await readInvoiceDocument(w.owner, invoiceId)).balanceCents).toBe('0');
    const snapshots = () =>
      w.org.query(
        `select e.body#>>'{payload,amountPaidCents}' as amount,
      array_agg(d.consumer order by d.consumer) as consumers from core.event_outbox e join core.event_deliveries d
      on d.org_id=e.org_id and d.event_id=e.id where e.org_id=$1 and e.kind='invoice.paid.v1'
      and e.entity_id=$2 group by e.id`,
        [w.org.orgId, invoiceId],
      );
    expect(await snapshots()).toEqual([{ amount: '100000', consumers: ['crm', 'projects', 'pulse'] }]);
    expect(await failure(voidPayment(w.owner, payment.id, '  '))).toMatchObject({ code: 'VALIDATION' });
    await voidPayment(w.owner, payment.id, 'Check bounced');
    expect((await readInvoiceDocument(w.owner, invoiceId)).balanceCents).toBe('100000');
    expect(await snapshots()).toHaveLength(1);
    expect(await balance(w, '1200')).toBe(ar);
    const [audit] = await w.org.query<{ after: { reason: string } }>(
      `select after from ledger.activity where org_id = $1 and verb = 'payment.voided' and entity_id = $2`,
      [w.org.orgId, payment.id],
    );
    expect(audit?.after.reason).toBe('Check bounced');
    expect(await failure(voidPayment(w.owner, payment.id, 'Again'))).toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses a payment on a deposit until the deposit is voided, which sends it back to waiting', async () => {
    const payment = await recordPayment(w.owner, {
      customerId: w.customer,
      receivedOn: today,
      method: 'check',
      reference: '777',
      amountCents: B(25000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const depositId = await makeDeposit(w.owner, {
      paymentIds: [payment.id],
      depositedOn: today,
      bankAccountId: w.account['1000']!,
      feeCents: B(0),
      feeAccountId: null,
      memo: null,
    });
    const bank = await balance(w, '1000');
    expect(await failure(voidPayment(w.owner, payment.id, 'Wrong customer'))).toMatchObject({
      code: 'CONFLICT',
    });
    expect(await voidDeposit(w.owner, depositId, 'Deposit slip lost')).toEqual({ payments: 1 });
    expect(await balance(w, '1000')).toBe(bank - B(25000));
    const [row] = await w.org.query<{ deposit_id: string | null }>(
      'select deposit_id from ledger.payments where id = $1',
      [payment.id],
    );
    expect(row?.deposit_id).toBeNull();
    await voidPayment(w.owner, payment.id, 'Wrong customer');
  });
});

describe.skipIf(!ready)('recurring invoices that send themselves', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round2-recurring');
  });
  afterAll(async () => w?.org.destroy());

  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const template = (w: World, name: string) => ({
    customerId: w.customer,
    name,
    cadence: 'weekly' as const,
    weekday,
    dayOfMonth: null,
    lastDay: false,
    monthOfQuarter: null,
    startDate: today,
    endDate: null,
    termsId: null,
    memo: null,
    lines: [line(w, '850.00')],
    sendMode: 'send' as const,
    emailSubject: 'Your weekly storage',
    emailMessage: 'Same as every week.',
  });

  it('sends with its own subject, and a failed send keeps the draft and says why', async () => {
    const id = await saveRecurring(w.owner, null, template(w, 'Weekly storage'), null);
    const run = await runRecurringNow(w.owner);
    expect(run).toMatchObject({ made: 1, sent: 1, sendFailed: 0 });
    const [email] = await w.org.query<{ subject: string; message: string }>(
      `select subject, message from ledger.emails where org_id = $1 and kind = 'invoice'`,
      [w.org.orgId],
    );
    expect(email).toMatchObject({ subject: 'Your weekly storage', message: 'Same as every week.' });
    const [made] = await w.org.query<{ status: string }>(
      'select status from ledger.invoices where recurring_invoice_id = $1',
      [id],
    );
    expect(made?.status).toBe('sent');

    const failing = await saveRecurring(w.owner, null, template(w, 'Weekly labels'), null);
    await w.org.query(
      `update ledger.customer_profiles set billing_emails = '{}' where org_id = $1 and customer_id = $2`,
      [w.org.orgId, w.customer],
    );
    const second = await runRecurringNow(w.owner);
    expect(second).toMatchObject({ made: 1, sent: 0, sendFailed: 1 });
    const [draft] = await w.org.query<{ status: string }>(
      'select status from ledger.invoices where recurring_invoice_id = $1',
      [failing],
    );
    expect(draft?.status).toBe('draft');
    const [flag] = await w.org.query<{ last_send_error: string | null }>(
      'select last_send_error from ledger.recurring_invoices where id = $1',
      [failing],
    );
    expect(flag?.last_send_error).toBeTruthy();
  });
});

describe.skipIf(!ready)('invoice files', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round2-files');
  });
  afterAll(async () => w?.org.destroy());

  it('keeps a file on the invoice, ticked to go with the email until it is cleared', async () => {
    const invoiceId = await createInvoiceDraft(w.owner, 'invoice', invoiceInput(w));
    const file = await uploadInvoiceFile(w.owner, {
      invoiceId,
      name: 'work-order.pdf',
      contentType: 'application/pdf',
      bytes: PDF,
    });
    expect(file.sendWithEmail).toBe(true);
    expect((await readAttachment(w.owner, file.id)).contentType).toBe('application/pdf');
    await setInvoiceFileSend(w.owner, file.id, false);
    expect((await listInvoiceFiles(w.owner, invoiceId)).map((row) => row.sendWithEmail)).toEqual([false]);
    expect(
      await failure(
        uploadInvoiceFile(w.owner, {
          invoiceId,
          name: 'note.txt',
          contentType: 'text/plain',
          bytes: new Uint8Array([0x68, 0x69]),
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    await removeInvoiceFile(w.owner, file.id);
    expect(await listInvoiceFiles(w.owner, invoiceId)).toEqual([]);
  });
});

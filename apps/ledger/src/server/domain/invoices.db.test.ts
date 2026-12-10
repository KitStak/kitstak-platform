/**
 * Phase 2 on the real database (docs/ledger/SPEC.md 13, "2. Invoices and posting"), as the plain
 * role with the guard on. A throwaway org; the org cascade removes it at the end.
 *
 * Proves:
 *   - INV-1042 (4.2, 4.4): the stamped lines, the totals and the exact entry; the queued email
 *     with its PDF attachment kept in the outbox; the view link;
 *   - every posting rule for invoices and credit notes balances, and AR follows the documents;
 *   - numbers have no gaps across a failed send, and two sends of one draft make one number;
 *   - a sent invoice changes only while its month is open and nothing is applied (reverse, post
 *     again); a sent invoice in a closed month refuses edit and void;
 *   - void posts the reversing entry; credit notes issue, post and apply;
 *   - a recurring run twice makes one draft;
 *   - the public link: no workspace needed, expires, views logged;
 *   - rights per role; the trial balance balances.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { createTaxRate } from '@/server/domain/tax-rates';
import { createItem } from '@/server/domain/items';
import {
  createInvoiceDraft,
  creditInvoiceLine,
  deleteInvoiceDraft,
  updateInvoiceDraft,
  type InvoiceInput,
} from '@/server/domain/invoices';
import {
  applyCreditNote,
  editSentInvoice,
  resendInvoice,
  sendInvoice,
  voidInvoice,
} from '@/server/domain/invoice-posting';
import { deliverInvoiceEmail } from '@/server/domain/invoice-email';
import { getInvoiceDetail, listInvoices } from '@/server/domain/invoice-reads';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { customerContext, findPublicInvoice, recordPublicView } from '@/server/domain/public-links';
import { getRecurring, makeDueRecurringDrafts, saveRecurring } from '@/server/domain/recurring';
import { getJournalEntry, listJournal, postManualEntry, reverseManualEntry } from '@/server/domain/journal';
import { trialBalance } from '@/server/domain/reports';
import { routeMissing } from '@/features/routes/route-missing';
import { renderInvoicePdf } from '@/server/pdf/invoice';
import { isDomainError } from '@/server/errors';
import { addDays, todayInZone } from '@/lib/dates';
import { rightsFor, type LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message };
    throw error;
  }
}

describe.skipIf(!ready)('invoices and posting on the database', () => {
  let org: TestOrg;
  let owner: DomainContext;
  const roles = {} as Record<Exclude<LedgerRole, 'owner' | 'none'>, DomainContext>;
  let customerId: string;
  let otherCustomerId: string;
  let rateId: string;
  const account: Record<string, string> = {};
  const today = todayInZone('UTC');

  /** The INV-1042 draft: storage, kit assembly and taxable labels (4.2). */
  const inv1042 = (issueDate = today, customer = () => customerId): InvoiceInput => ({
    customerId: customer(),
    issueDate,
    termsId: null,
    dueDate: null,
    poNumber: 'PO-77',
    memo: 'Thank you.',
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Storage, pallet months',
        quantity: '412',
        unitPrice: '18.5000',
        accountId: account['4100']!,
        taxRateId: null,
        serviceDate: null,
      },
      {
        itemId: null,
        description: 'Kit assembly',
        quantity: '3000',
        unitPrice: '2.7500',
        accountId: account['4000']!,
        taxRateId: null,
        serviceDate: null,
      },
      {
        itemId: null,
        description: 'Labels',
        quantity: '3000',
        unitPrice: '0.0350',
        accountId: account['4400']!,
        taxRateId: rateId,
        serviceDate: null,
      },
    ],
  });

  const small = (amount: string, issueDate = today): InvoiceInput => ({
    ...inv1042(issueDate),
    poNumber: null,
    lines: [
      {
        itemId: null,
        description: 'Storage',
        quantity: '1',
        unitPrice: amount,
        accountId: account['4100']!,
        taxRateId: null,
        serviceDate: null,
      },
    ],
  });

  /** Per account net (debit minus credit) of every entry for one source. */
  async function entryLines(sourceId: string) {
    return org.query<{ number: string; posting_seq: number; account: string; debit: string; credit: string }>(
      `select e.number, e.posting_seq, a.number as account, l.debit_cents::text as debit, l.credit_cents::text as credit
         from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id join ledger.accounts a on a.id = l.account_id
        where e.org_id = $1 and e.source_id = $2 order by e.posting_seq, l.line_no`,
      [org.orgId, sourceId],
    );
  }

  async function arBalance(): Promise<bigint> {
    const [row] = await org.query<{ ar: string }>(
      `select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as ar from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id
        where l.org_id = $1 and a.system_key = 'ar'`,
      [org.orgId],
    );
    return B(row!.ar);
  }

  async function openAr(): Promise<bigint> {
    const [row] = await org.query<{ open: string }>(
      `select coalesce(sum(case when kind = 'invoice' then balance_cents else -balance_cents end), 0)::text as open
         from ledger.invoices where org_id = $1 and deleted_at is null and status in ('sent', 'partially_paid', 'open')`,
      [org.orgId],
    );
    return B(row!.open);
  }

  async function closeMonth(date: string) {
    await org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())
                     on conflict (org_id, period_month) do update set status = 'closed'`,
      [org.orgId, date],
    );
  }

  async function reopenMonth(date: string) {
    await org.query(
      `update ledger.periods set status = 'open', reopened_at = now(), reopen_reason = 'test' where org_id = $1 and period_month = date_trunc('month', $2::date)::date`,
      [org.orgId, date],
    );
  }

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    // Mail never leaves the machine in tests: no key means the outbox.
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-invoices');
    owner = await org.member('owner', 'Invoice Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(
      `update ledger.settings set timezone = 'UTC', company_name = 'KitStak Test Shop', remit_text = 'ACH to account 1234.' where org_id = $1`,
      [org.orgId],
    );
    for (const role of ['admin', 'bookkeeper', 'approver', 'viewer', 'submitter'] as const) {
      const ctx = await org.member('member', `Invoice ${role}`);
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        ctx.userId,
        role,
      ]);
      roles[role] = ctx;
    }
    for (const row of await org.query<{ id: string; number: string }>(
      `select id, number from ledger.accounts where org_id = $1`,
      [org.orgId],
    ))
      account[row.number] = row.id;
    const base = {
      phone: null,
      billingContactName: 'Ana Ruiz',
      billingAddress: {
        line1: '1 Dock St',
        city: 'Austin',
        region: 'TX',
        postalCode: '78701',
        country: 'US',
      },
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    };
    customerId = await createCustomer(owner, {
      ...base,
      code: 'HRB',
      name: 'Harbor Roast Collective',
      billingEmails: ['ap@harborroast.example'],
    });
    otherCustomerId = await createCustomer(owner, {
      ...base,
      code: 'NOE',
      name: 'No Email Co',
      billingEmails: [],
    });
    rateId = await createTaxRate(owner, {
      name: 'Texas: Austin 8.25%',
      rateMillionths: 82500,
      accountId: null,
      agency: 'Texas Comptroller',
    });
    await createItem(owner, {
      code: 'LABEL',
      name: 'Labels',
      description: null,
      unitLabel: 'label',
      defaultPrice: '0.0350',
      accountId: account['4400']!,
      taxRateId: rateId,
    });
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('INV-1042: stamps, totals, numbers and posts the exact entry, and queues the email with its PDF in the outbox', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', inv1042());
    const draft = await readInvoiceDocument(owner, id);
    expect(draft).toMatchObject({
      status: 'draft',
      number: null,
      subtotalCents: '1597700',
      taxCents: '866',
      totalCents: '1598566',
      balanceCents: '1598566',
    });
    expect(draft.lines.map((line) => [line.amountCents, line.taxCents])).toEqual([
      ['762200', '0'],
      ['825000', '0'],
      ['10500', '866'],
    ]);
    expect(draft.taxByRate).toEqual([
      {
        taxRateId: rateId,
        name: 'Texas: Austin 8.25%',
        rateMillionths: 82500,
        baseCents: '10500',
        taxCents: '866',
      },
    ]);
    expect(draft.dueDate).toBe(addDays(today, 30));
    expect(await entryLines(id)).toEqual([]);

    const sent = await sendInvoice(owner, id, { email: true });
    expect(sent.number).toBe('INV-1001');
    const lines = await entryLines(id);
    expect(lines.map((line) => [line.account, line.debit, line.credit])).toEqual([
      ['1100', '1598566', '0'],
      ['4100', '0', '762200'],
      ['4000', '0', '825000'],
      ['4400', '0', '10500'],
      ['2200', '0', '866'],
    ]);
    const after = await readInvoiceDocument(owner, id);
    expect(after).toMatchObject({
      status: 'sent',
      number: 'INV-1001',
      sendCount: 1,
      balanceCents: '1598566',
      lastEntryId: expect.any(String),
    });

    const [email] = await org.query<{
      status: string;
      dedupe_key: string;
      to: string[];
      body_text: string;
      subject: string;
    }>(
      `select status, dedupe_key, "to", body_text, subject from ledger.emails where org_id = $1 and entity_id = $2`,
      [org.orgId, id],
    );
    expect(email).toMatchObject({
      status: 'queued',
      dedupe_key: `invoice:${id}:send:1`,
      to: ['ap@harborroast.example'],
      subject: 'Invoice INV-1001 from KitStak Test Shop',
    });
    expect(email!.body_text).toContain('{link}');
    expect(email!.body_text).not.toContain(sent.token);
    const delivered = await deliverInvoiceEmail(owner, sent.emailId!, sent.token);
    expect(delivered).toMatchObject({
      status: 'queued',
      provider: 'outbox',
      attachments: [
        { filename: 'INV-1001.pdf', contentType: 'application/pdf', sizeBytes: expect.any(Number) },
      ],
    });
    expect(delivered!.attachments[0]!.sizeBytes).toBeGreaterThan(1000);
    const [kept] = await org.query<{ provider: string; attachments: unknown[]; status: string }>(
      `select provider, attachments, status from ledger.emails where id = $1`,
      [sent.emailId],
    );
    expect(kept).toMatchObject({ provider: 'outbox', status: 'queued' });
    expect(kept!.attachments).toHaveLength(1);

    const pdf = await renderInvoicePdf(after);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe('%PDF-');
    expect(Buffer.from(await renderInvoicePdf(after)).equals(Buffer.from(pdf))).toBe(true);

    // The link holds only a hash; the token opens exactly this invoice with no workspace.
    const [link] = await org.query<{ token_hash: string; expires_at: Date }>(
      `select token_hash, expires_at from ledger.public_links where invoice_id = $1`,
      [id],
    );
    expect(link!.token_hash).not.toContain(sent.token);
    expect(new Date(link!.expires_at).getTime()).toBeGreaterThan(Date.now() + 364 * 86_400_000);
    const hit = await findPublicInvoice(sent.token);
    expect(hit).toMatchObject({ orgId: org.orgId, invoiceId: id });
    await recordPublicView(customerContext(hit!), hit!, 'page');
    await recordPublicView(
      customerContext((await findPublicInvoice(sent.token))!),
      (await findPublicInvoice(sent.token))!,
      'pdf',
    );
    const views = await org.query(
      `select actor_kind from ledger.activity where org_id = $1 and entity_id = $2 and verb = 'invoice.viewed'`,
      [org.orgId, id],
    );
    expect(views).toEqual([{ actor_kind: 'customer' }]);
    expect(await findPublicInvoice('x'.repeat(40))).toBeNull();
    await org.query(
      `update ledger.public_links set expires_at = now() - interval '1 minute' where invoice_id = $1`,
      [id],
    );
    expect(await findPublicInvoice(sent.token)).toBeNull();

    // A resend renews every live link and queues send 2.
    const again = await resendInvoice(owner, id);
    expect(await findPublicInvoice(again.token)).not.toBeNull();
    expect(await findPublicInvoice(sent.token)).not.toBeNull();
    const [resent] = await org.query<{ dedupe_key: string }>(
      `select dedupe_key from ledger.emails where id = $1`,
      [again.emailId],
    );
    expect(resent!.dedupe_key).toBe(`invoice:${id}:send:2`);
    expect(await arBalance()).toBe(await openAr());
  });

  it('refuses to send without an invoice email, but marks as sent without one', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', {
      ...small('100.00'),
      customerId: otherCustomerId,
    });
    expect((await failure(sendInvoice(owner, id, { email: true })))?.message).toMatch(/no invoice email/);
    const marked = await sendInvoice(owner, id, { email: false });
    expect(marked.emailId).toBeNull();
    expect((await readInvoiceDocument(owner, id)).sendCount).toBe(0);
    expect(
      await org.query(
        `select verb from ledger.activity where entity_id = $1 and verb = 'invoice.marked_sent'`,
        [id],
      ),
    ).toHaveLength(1);
  });

  it('leaves no number gap across a failed send, and two sends of one draft make one number', async () => {
    const before = await org.query<{ next_value: string }>(
      `select next_value::text from ledger.number_sequences where org_id = $1 and doc_type = 'invoice'`,
      [org.orgId],
    );
    const broken = await createInvoiceDraft(owner, 'invoice', small('50.00'));
    // A header that no longer matches its lines: the entry cannot balance, after the number is taken.
    await org.query(
      `update ledger.invoices set subtotal_cents = subtotal_cents + 1, total_cents = total_cents + 1, balance_cents = balance_cents + 1 where id = $1`,
      [broken],
    );
    expect((await failure(sendInvoice(owner, broken, { email: false })))?.code).toBe('VALIDATION');
    const afterFail = await org.query<{ next_value: string }>(
      `select next_value::text from ledger.number_sequences where org_id = $1 and doc_type = 'invoice'`,
      [org.orgId],
    );
    expect(afterFail).toEqual(before);
    expect((await readInvoiceDocument(owner, broken)).status).toBe('draft');

    const id = await createInvoiceDraft(owner, 'invoice', small('75.00'));
    const results = await Promise.allSettled([
      sendInvoice(owner, id, { email: false }),
      sendInvoice(roles.bookkeeper, id, { email: false }),
    ]);
    const done = results.filter((result) => result.status === 'fulfilled');
    expect(done).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' },
    });
    const number = (done[0] as PromiseFulfilledResult<{ number: string }>).value.number;
    expect(number).toBe(`INV-${before[0]!.next_value}`);
    expect((await entryLines(id)).filter((line) => line.account === '1100')).toHaveLength(1);

    const sentNumbers = await org.query<{ n: number }>(
      `select substring(number from 5)::int as n from ledger.invoices where org_id = $1 and kind = 'invoice' and number is not null order by 1`,
      [org.orgId],
    );
    const values = sentNumbers.map((row) => row.n);
    expect(values).toEqual(values.map((_, index) => values[0]! + index));
    await deleteInvoiceDraft(owner, broken);
  });

  it('edits a sent invoice while its month is open and nothing is applied: reverse, then post again', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', small('100.00'));
    await sendInvoice(owner, id, { email: false });
    const doc = await readInvoiceDocument(owner, id);
    expect((await failure(editSentInvoice(owner, id, small('120.00'), doc.version - 1)))?.message).toMatch(
      /Someone else changed/,
    );
    await editSentInvoice(owner, id, small('120.00'), doc.version);
    const lines = await entryLines(id);
    expect(lines.map((line) => [line.posting_seq, line.account, line.debit, line.credit])).toEqual([
      [0, '1100', '10000', '0'],
      [0, '4100', '0', '10000'],
      [1, '1100', '0', '10000'],
      [1, '4100', '10000', '0'],
      [2, '1100', '12000', '0'],
      [2, '4100', '0', '12000'],
    ]);
    const edited = await readInvoiceDocument(owner, id);
    expect(edited).toMatchObject({ status: 'sent', totalCents: '12000', balanceCents: '12000' });
    const [log] = await org.query<{ before: { totalCents: string }; after: { totalCents: string } }>(
      `select before, after from ledger.activity where entity_id = $1 and verb = 'invoice.edited'`,
      [id],
    );
    expect([log!.before.totalCents, log!.after.totalCents]).toEqual(['10000', '12000']);
    expect(await arBalance()).toBe(await openAr());
  });

  it('a sent invoice in a closed month refuses edit and void; a draft there refuses to send and takes no number', async () => {
    const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1);
    const id = await createInvoiceDraft(owner, 'invoice', small('80.00', lastMonth));
    await sendInvoice(owner, id, { email: false });
    const draftThere = await createInvoiceDraft(owner, 'invoice', small('30.00', lastMonth));
    await closeMonth(lastMonth);
    try {
      const doc = await readInvoiceDocument(owner, id);
      expect(
        (await failure(editSentInvoice(owner, id, small('90.00', lastMonth), doc.version)))?.message,
      ).toBe('This invoice is in a closed month. Make a credit note instead.');
      expect((await failure(voidInvoice(owner, id, 'Wrong customer')))?.message).toBe(
        'This invoice is in a closed month. Make a credit note instead.',
      );
      // Moving it out of the closed month is refused too (the old date is closed).
      expect((await failure(editSentInvoice(owner, id, small('90.00', today), doc.version)))?.code).toBe(
        'CONFLICT',
      );
      const seq = await org.query(
        `select next_value from ledger.number_sequences where org_id = $1 and doc_type = 'invoice'`,
        [org.orgId],
      );
      expect((await failure(sendInvoice(owner, draftThere, { email: false })))?.message).toMatch(
        /is closed\. Date it in/,
      );
      expect(
        await org.query(
          `select next_value from ledger.number_sequences where org_id = $1 and doc_type = 'invoice'`,
          [org.orgId],
        ),
      ).toEqual(seq);
      expect((await getInvoiceDetail(owner, id))?.monthClosed).toBe(true);
    } finally {
      await reopenMonth(lastMonth);
    }
    await deleteInvoiceDraft(owner, draftThere);
  });

  it('voids a sent invoice with a reason: the reversing entry on the issue date, AR back to zero for it', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', inv1042());
    await sendInvoice(owner, id, { email: false });
    expect((await failure(voidInvoice(owner, id, ' ')))?.code).toBe('VALIDATION');
    await voidInvoice(owner, id, 'Sent to the wrong customer');
    const lines = await entryLines(id);
    expect(lines).toHaveLength(10);
    const net = new Map<string, bigint>();
    for (const line of lines)
      net.set(line.account, (net.get(line.account) ?? B(0)) + B(line.debit) - B(line.credit));
    expect([...net.values()].every((value) => value === B(0))).toBe(true);
    const doc = await readInvoiceDocument(owner, id);
    expect(doc).toMatchObject({ status: 'void', voidReason: 'Sent to the wrong customer' });
    expect((await failure(voidInvoice(owner, id, 'again')))?.code).toBe('CONFLICT');
    const [reversal] = await org.query<{ entry_date: string; reverses_entry_id: string | null }>(
      `select entry_date::text, reverses_entry_id from ledger.journal_entries where source_id = $1 and posting_seq = 1`,
      [id],
    );
    expect(reversal).toMatchObject({ entry_date: doc.issueDate, reverses_entry_id: expect.any(String) });
    expect(await arBalance()).toBe(await openAr());
  });

  it('credit notes: "Credit a line" drafts it, issuing posts Dr revenue and tax, Cr AR, and applying it lowers the invoice', async () => {
    const invoiceId = await createInvoiceDraft(owner, 'invoice', inv1042());
    await sendInvoice(owner, invoiceId, { email: false });
    const labels = (await readInvoiceDocument(owner, invoiceId)).lines.find(
      (line) => line.description === 'Labels',
    )!;
    const noteId = await creditInvoiceLine(owner, invoiceId, labels.id);
    const note = await readInvoiceDocument(owner, noteId);
    expect(note).toMatchObject({
      kind: 'credit_note',
      status: 'draft',
      creditForInvoiceId: invoiceId,
      totalCents: '11366',
    });
    const issued = await sendInvoice(owner, noteId, { email: false });
    expect(issued.number).toBe('CN-1001');
    expect((await entryLines(noteId)).map((line) => [line.account, line.debit, line.credit])).toEqual([
      ['4400', '10500', '0'],
      ['2200', '866', '0'],
      ['1100', '0', '11366'],
    ]);
    expect((await failure(applyCreditNote(owner, noteId, invoiceId, B(20000))))?.code).toBe('VALIDATION');
    await applyCreditNote(owner, noteId, invoiceId, B(11366));
    expect(await readInvoiceDocument(owner, invoiceId)).toMatchObject({
      status: 'partially_paid',
      creditedCents: '11366',
      balanceCents: String(1598566 - 11366),
    });
    expect(await readInvoiceDocument(owner, noteId)).toMatchObject({
      status: 'applied',
      appliedCents: '11366',
      balanceCents: '0',
    });
    // Applying made no entry (both sides are AR); something applied now refuses edit and void.
    expect(await entryLines(noteId)).toHaveLength(3);
    const doc = await readInvoiceDocument(owner, invoiceId);
    expect((await failure(editSentInvoice(owner, invoiceId, inv1042(), doc.version)))?.message).toMatch(
      /already applied/,
    );
    expect((await failure(voidInvoice(owner, invoiceId, 'Not wanted')))?.message).toMatch(
      /Something is applied/,
    );
    expect((await getInvoiceDetail(owner, invoiceId))?.applications).toHaveLength(1);
    expect(await arBalance()).toBe(await openAr());
  });

  it('a recurring run twice makes one draft, and a retry of a run already made adds nothing', async () => {
    const start = addDays(today, -40);
    const templateId = await saveRecurring(
      owner,
      null,
      {
        customerId,
        name: 'Monthly storage minimum',
        cadence: 'monthly',
        weekday: null,
        dayOfMonth: Number(start.slice(8, 10)) > 28 ? 28 : Number(start.slice(8, 10)),
        lastDay: false,
        monthOfQuarter: null,
        startDate: start,
        endDate: null,
        termsId: null,
        memo: 'Storage minimum',
        lines: [
          {
            itemId: null,
            description: 'Storage minimum',
            quantity: '1',
            unitPrice: '500.00',
            accountId: account['4100']!,
            taxRateId: null,
            serviceDate: null,
          },
        ],
      },
      null,
    );
    const first = await makeDueRecurringDrafts(owner, today);
    expect(first.made).toBeGreaterThanOrEqual(1);
    const second = await makeDueRecurringDrafts(owner, today);
    expect(second).toEqual({
      made: 0,
      alreadyMade: 0,
      closedMonth: 0,
      failed: 0,
      invoiceIds: [],
      sent: 0,
      sendFailed: 0,
      emails: [],
    });
    // A retry from the same start (the next run date not moved on yet) finds the drafts by their source ref.
    await org.query(`update ledger.recurring_invoices set next_run_date = $2 where id = $1`, [
      templateId,
      (await getRecurring(owner, templateId))!.drafts.at(-1)!.issueDate,
    ]);
    const retry = await makeDueRecurringDrafts(owner, today);
    expect(retry.made).toBe(0);
    expect(retry.alreadyMade).toBe(first.made);
    const detail = (await getRecurring(owner, templateId))!;
    expect(detail.drafts).toHaveLength(first.made);
    expect(detail.drafts.every((draft) => draft.status === 'draft' && draft.totalCents === '50000')).toBe(
      true,
    );
    expect(detail.nextRunDate > today).toBe(true);
    // The layout's route guard lets the new page through and knows this template.
    expect(await routeMissing(owner, '/invoices/recurring/new', rightsFor('owner'))).toBe(false);
    expect(await routeMissing(owner, `/invoices/recurring/${templateId}`, rightsFor('owner'))).toBe(false);
    expect(await routeMissing(owner, '/invoices/recurring/nope', rightsFor('owner'))).toBe(true);
    const refs = await org.query<{ source: string; source_ref: string }>(
      `select source, source_ref from ledger.invoices where recurring_invoice_id = $1`,
      [templateId],
    );
    expect(
      refs.every((row) => row.source === 'recurring' && row.source_ref.startsWith(`rec:${templateId}:`)),
    ).toBe(true);
  });

  it('a draft saves with its version and edits only as a draft', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', small('10.00'));
    const doc = await readInvoiceDocument(owner, id);
    await updateInvoiceDraft(owner, id, small('11.00'), doc.version);
    expect((await failure(updateInvoiceDraft(owner, id, small('12.00'), doc.version)))?.message).toMatch(
      /Someone else changed/,
    );
    expect((await readInvoiceDocument(owner, id)).totalCents).toBe('1100');
    expect(
      (
        await failure(
          createInvoiceDraft(owner, 'invoice', {
            ...small('1.00'),
            lines: [
              {
                itemId: null,
                description: 'x',
                quantity: '1',
                unitPrice: '1',
                accountId: account['1100']!,
                taxRateId: null,
                serviceDate: null,
              },
            ],
          }),
        )
      )?.message,
    ).toMatch(/income account/);
    await deleteInvoiceDraft(owner, id);
    expect(await getInvoiceDetail(owner, id)).toBeNull();
  });

  it('rights per role: writers write, readers read, the rest get nothing', async () => {
    for (const role of ['admin', 'bookkeeper'] as const) {
      const id = await createInvoiceDraft(roles[role], 'invoice', small('5.00'));
      await sendInvoice(roles[role], id, { email: false });
    }
    for (const role of ['approver', 'viewer', 'submitter'] as const) {
      expect((await failure(createInvoiceDraft(roles[role], 'invoice', small('5.00'))))?.code, role).toBe(
        'FORBIDDEN',
      );
    }
    const someId = (await listInvoices(owner, { tab: 'all' })).rows[0]!.id;
    for (const role of ['approver', 'viewer', 'submitter'] as const) {
      expect((await failure(voidInvoice(roles[role], someId, 'no')))?.code, role).toBe('FORBIDDEN');
    }
    expect((await listInvoices(roles.viewer, { tab: 'open' })).rows.length).toBeGreaterThan(0);
    for (const role of ['approver', 'submitter'] as const) {
      expect((await failure(listInvoices(roles[role], { tab: 'open' })))?.code, role).toBe('FORBIDDEN');
      expect((await failure(getInvoiceDetail(roles[role], someId)))?.code, role).toBe('FORBIDDEN');
      expect((await failure(trialBalance(roles[role])))?.code, role).toBe('FORBIDDEN');
    }
    expect((await failure(postManualEntry(roles.viewer, { date: today, memo: 'x', lines: [] })))?.code).toBe(
      'FORBIDDEN',
    );
  });

  it('the journal lists every entry, manual entries balance and reverse, and the trial balance balances', async () => {
    const number = await postManualEntry(owner, {
      date: today,
      memo: 'Owner put money in',
      lines: [
        { accountId: account['1000']!, debitCents: B(250000), creditCents: B(0), memo: null },
        { accountId: account['3000']!, debitCents: B(0), creditCents: B(250000), memo: null },
      ],
    });
    expect(
      (
        await failure(
          postManualEntry(owner, {
            date: today,
            memo: 'Off',
            lines: [
              { accountId: account['1000']!, debitCents: B(1), creditCents: B(0), memo: null },
              { accountId: account['3000']!, debitCents: B(0), creditCents: B(2), memo: null },
            ],
          }),
        )
      )?.code,
    ).toBe('VALIDATION');
    const entry = (await getJournalEntry(owner, number))!;
    expect(entry.lines.map((line) => [line.accountNumber, line.debitCents, line.creditCents])).toEqual([
      ['1000', '250000', '0'],
      ['3000', '0', '250000'],
    ]);
    const reversal = await reverseManualEntry(owner, entry.id, today);
    expect((await getJournalEntry(owner, reversal))?.reversesNumber).toBe(number);
    expect((await failure(reverseManualEntry(owner, entry.id, today)))?.code).toBe('CONFLICT');
    const listed = await listJournal(owner);
    expect(listed.some((row) => row.sourceLabel === 'INV-1001')).toBe(true);
    const tb = await trialBalance(owner, today);
    expect(tb.balanced).toBe(true);
    expect(tb.totalDebitCents).toBe(tb.totalCreditCents);
    const ar = tb.rows.find((row) => row.number === '1100')!;
    expect(B(ar.debitCents) - B(ar.creditCents)).toBe(await openAr());
    // account_month_totals equals the lines.
    const [check] = await org.query<{ off: number }>(
      `select count(*)::int as off from (
         select account_id, period_month, sum(debit_cents) d, sum(credit_cents) c from ledger.journal_lines where org_id = $1 group by 1, 2
       ) l full join ledger.account_month_totals t on t.org_id = $1 and t.account_id = l.account_id and t.period_month = l.period_month
       where t.org_id = $1 and (l.d is distinct from t.debit_cents or l.c is distinct from t.credit_cents)`,
      [org.orgId],
    );
    expect(check!.off).toBe(0);
  });
});

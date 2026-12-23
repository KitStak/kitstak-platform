/**
 * Phase 3 on the real database (docs/ledger/SPEC.md 13, "3. Collections"), as the plain role with
 * the guard on. Throwaway orgs; the org cascade removes them at the end.
 *
 * Proves:
 *   - the 4.4 worked example: a payment of 800000 to undeposited funds posts Dr 1050, Cr 1100 and
 *     leaves INV-1042 part paid with 798566 due;
 *   - a payment across two invoices with the rest unapplied, applied later, removed, refunded;
 *     a deposit with a fee; credit note refunds;
 *   - write offs above the limit wait for approval; a reversal makes the invoice due again;
 *   - disputes lower the undisputed balance only, and resolve with a credit note or by dropping;
 *   - reminders: never twice for the same offset; a promise pauses them and a missed one resumes them;
 *   - a promise over several invoices replaces only the pending promises that share one of them;
 *   - Home's write off, missed promise and dispute counts are the lists on Collections, row for row;
 *   - two payments applied to one invoice at once never overpay it;
 *   - aging equals AR for every as of date after a random sequence (a property test), and the
 *     unapplied payments equal Customer credits.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createCustomer } from '@/server/domain/customers';
import { createTaxRate } from '@/server/domain/tax-rates';
import { createInvoiceDraft, creditInvoiceLine, type InvoiceInput } from '@/server/domain/invoices';
import { applyCreditNote, editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { applyPaymentCredit, recordPayment, refundCredit, removeApplication } from '@/server/domain/payments';
import { makeDeposit } from '@/server/domain/deposits';
import {
  checkPromises,
  decideWriteOff,
  makePromise,
  openDispute,
  resolveDispute,
  reverseWriteOff,
  writeOffInvoice,
} from '@/server/domain/collections';
import {
  runReminders,
  sendReminderNow,
  deliverReminder,
  previewInvoiceReminder,
} from '@/server/domain/reminders';
import { agingAsOf, agingReport } from '@/server/domain/aging-reads';
import { collectionsAttention } from '@/server/domain/collections-attention';
import { needsYou } from '@/server/domain/home';
import { customerStatement, emailStatement } from '@/server/domain/statements';
import { getPaymentDetail, invoiceCollections, listPayments } from '@/server/domain/payment-reads';
import { renderStatementPdf } from '@/server/pdf/statement';
import { isDomainError } from '@/server/errors';
import { addDays, todayInZone, weekdayOf } from '@/lib/dates';
import type { LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');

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
  roles: Record<Exclude<LedgerRole, 'owner' | 'none'>, DomainContext>;
  account: Record<string, string>;
  rateId: string;
  customer: (code: string, emails?: string[]) => Promise<string>;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Collections Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(
    `update ledger.settings set timezone = 'UTC', company_name = 'KitStak Test Shop', remit_text = 'ACH to account 1234.' where org_id = $1`,
    [org.orgId],
  );
  const roles = {} as World['roles'];
  for (const role of ['admin', 'bookkeeper', 'approver', 'viewer', 'submitter'] as const) {
    const ctx = await org.member('member', `Collections ${role}`);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      ctx.userId,
      role,
    ]);
    roles[role] = ctx;
  }
  const account: Record<string, string> = {};
  for (const row of await org.query<{ id: string; number: string }>(
    `select id, number from ledger.accounts where org_id = $1`,
    [org.orgId],
  ))
    account[row.number] = row.id;
  const rateId = await createTaxRate(owner, {
    name: 'Texas: Austin 8.25%',
    rateMillionths: 82500,
    accountId: null,
    agency: 'Texas Comptroller',
  });
  const base = {
    phone: null,
    billingContactName: 'Ana Ruiz',
    billingAddress: null,
    termsId: null,
    defaultTaxRateId: null,
    taxExempt: false,
    exemptionNote: null,
    remindersEnabled: true,
    notes: null,
  };
  const customer = (code: string, emails = [`ap@${code.toLowerCase()}.example`]) =>
    createCustomer(owner, { ...base, code, name: `Customer ${code}`, billingEmails: emails });
  return { org, owner, roles, account, rateId, customer };
}

/** Sums the AR or Customer credits account as of a date: debit minus credit (AR) or credit minus debit (credits). */
async function accountAsOf(
  world: World,
  key: 'ar' | 'customer_credit' | 'undeposited',
  asOf: string,
): Promise<bigint> {
  const [row] = await world.org.query<{ net: string }>(
    `select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id
      where l.org_id = $1 and a.system_key = $2 and l.entry_date <= $3::date`,
    [world.org.orgId, key, asOf],
  );
  return key === 'customer_credit' ? -B(row!.net) : B(row!.net);
}

describe.skipIf(!ready)('collections on the database', () => {
  let w: World;
  let harbor: string;

  const inv1042 = (issueDate: string, customerId: string): InvoiceInput => ({
    customerId,
    issueDate,
    termsId: null,
    dueDate: null,
    poNumber: 'HRC-5521',
    memo: null,
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Storage, pallet months',
        quantity: '412',
        unitPrice: '18.5000',
        accountId: w.account['4100']!,
        taxRateId: null,
        serviceDate: null,
      },
      {
        itemId: null,
        description: 'Kit assembly',
        quantity: '3000',
        unitPrice: '2.7500',
        accountId: w.account['4000']!,
        taxRateId: null,
        serviceDate: null,
      },
      {
        itemId: null,
        description: 'Labels',
        quantity: '3000',
        unitPrice: '0.0350',
        accountId: w.account['4400']!,
        taxRateId: w.rateId,
        serviceDate: null,
      },
    ],
  });

  const simple = (
    customerId: string,
    amount: string,
    issueDate: string,
    dueDate: string | null = null,
  ): InvoiceInput => ({
    customerId,
    issueDate,
    termsId: null,
    dueDate,
    poNumber: null,
    memo: null,
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Storage',
        quantity: '1',
        unitPrice: amount,
        accountId: w.account['4100']!,
        taxRateId: null,
        serviceDate: null,
      },
    ],
  });

  async function sent(input: InvoiceInput): Promise<string> {
    const id = await createInvoiceDraft(w.owner, 'invoice', input);
    await sendInvoice(w.owner, id, { email: false });
    return id;
  }

  const doc = (id: string) => readInvoiceDocument(w.owner, id);

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    w = await makeWorld('ledger-collections');
    harbor = await w.customer('HRB');
  });

  afterAll(async () => {
    await w?.org.destroy();
  });

  it('the 4.4 worked example: 800000 to undeposited funds posts Dr 1050, Cr 1100 and leaves 798566 due', async () => {
    const issue = addDays(today, -20);
    const id = await sent(inv1042(issue, harbor));
    expect((await doc(id)).totalCents).toBe('1598566');
    const payment = await recordPayment(w.owner, {
      customerId: harbor,
      receivedOn: addDays(today, -5),
      method: 'check',
      reference: '4471',
      amountCents: B(800000),
      depositToAccountId: null,
      memo: null,
      applications: [{ invoiceId: id, amountCents: B(800000) }],
    });
    expect(payment.number).toBe('PMT-1001');
    const lines = await w.org.query<{
      account: string;
      debit: string;
      credit: string;
      invoice_id: string | null;
    }>(
      `select a.number as account, l.debit_cents::text as debit, l.credit_cents::text as credit, l.invoice_id from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id
         join ledger.accounts a on a.id = l.account_id where e.org_id = $1 and e.source_type = 'payment' and e.source_id = $2 order by l.line_no`,
      [w.org.orgId, payment.id],
    );
    expect(lines.map((line) => [line.account, line.debit, line.credit])).toEqual([
      ['1050', '800000', '0'],
      ['1100', '0', '800000'],
    ]);
    expect(lines[1]!.invoice_id).toBe(id);
    expect(await doc(id)).toMatchObject({
      status: 'partially_paid',
      appliedCents: '800000',
      balanceCents: '798566',
    });
    const detail = await getPaymentDetail(w.owner, payment.number);
    expect(detail).toMatchObject({
      number: 'PMT-1001',
      amountCents: '800000',
      unappliedCents: '0',
      undeposited: true,
    });
    expect(detail!.applications).toHaveLength(1);
  });

  it('a payment across two invoices leaves the rest unapplied; it is applied later, removed and refunded', async () => {
    const acme = await w.customer('ACM');
    const a = await sent(simple(acme, '300.00', addDays(today, -40), addDays(today, -10)));
    const b = await sent(simple(acme, '200.00', addDays(today, -30), addDays(today, -1)));
    const c = await sent(simple(acme, '150.00', addDays(today, -3)));
    const pay = await recordPayment(w.owner, {
      customerId: acme,
      receivedOn: addDays(today, -2),
      method: 'ach',
      reference: null,
      amountCents: B(70000),
      depositToAccountId: w.account['1000']!,
      memo: null,
      applications: [
        { invoiceId: a, amountCents: B(30000) },
        { invoiceId: b, amountCents: B(15000) },
      ],
    });
    expect(await doc(a)).toMatchObject({ status: 'paid', balanceCents: '0' });
    expect(await doc(b)).toMatchObject({ status: 'partially_paid', balanceCents: '5000' });
    expect((await getPaymentDetail(w.owner, pay.id))!.unappliedCents).toBe('25000');
    expect(await accountAsOf(w, 'customer_credit', today)).toBe(B(25000));

    // More than the payment, or an invoice of another customer, is refused.
    expect(
      await failure(applyPaymentCredit(w.owner, pay.id, [{ invoiceId: c, amountCents: B(25001) }])),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(
      await failure(
        recordPayment(w.owner, {
          customerId: harbor,
          receivedOn: today,
          method: 'check',
          reference: null,
          amountCents: B(100),
          depositToAccountId: null,
          memo: null,
          applications: [{ invoiceId: c, amountCents: B(100) }],
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });

    await applyPaymentCredit(
      w.owner,
      pay.id,
      [
        { invoiceId: c, amountCents: B(15000) },
        { invoiceId: b, amountCents: B(5000) },
      ],
      today,
    );
    expect(await doc(c)).toMatchObject({ status: 'paid' });
    expect(await doc(b)).toMatchObject({ status: 'paid' });
    expect((await getPaymentDetail(w.owner, pay.id))!.unappliedCents).toBe('5000');
    expect(await accountAsOf(w, 'customer_credit', today)).toBe(B(5000));

    // Removing the at receipt application to A: A is due again and the money is a credit.
    const detail = await getPaymentDetail(w.owner, pay.id);
    const onA = detail!.applications.find((row) => row.invoiceId === a && !row.removedAt)!;
    await removeApplication(w.owner, onA.id);
    expect(await doc(a)).toMatchObject({ status: 'sent', balanceCents: '30000' });
    expect((await getPaymentDetail(w.owner, pay.id))!.unappliedCents).toBe('35000');
    expect(await failure(removeApplication(w.owner, onA.id))).toMatchObject({ code: 'CONFLICT' });
    // A later application removed: its own entry is reversed.
    const onC = (await getPaymentDetail(w.owner, pay.id))!.applications.find(
      (row) => row.invoiceId === c && !row.removedAt,
    )!;
    await removeApplication(w.owner, onC.id);
    expect(await doc(c)).toMatchObject({ status: 'sent', balanceCents: '15000' });
    expect(await accountAsOf(w, 'customer_credit', today)).toBe(B(50000));

    // Refund part of the credit from the bank.
    const refund = await refundCredit(w.owner, {
      from: { kind: 'payment', id: pay.id },
      amountCents: B(10000),
      refundedOn: today,
      bankAccountId: w.account['1000']!,
      method: 'check',
      reference: '9001',
      memo: null,
    });
    expect(refund.number).toMatch(/^PMT-/);
    expect((await getPaymentDetail(w.owner, pay.id))!.unappliedCents).toBe('40000');
    expect(
      await failure(
        refundCredit(w.owner, {
          from: { kind: 'payment', id: pay.id },
          amountCents: B(40001),
          refundedOn: today,
          bankAccountId: w.account['1000']!,
          method: 'check',
          reference: null,
          memo: null,
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(await accountAsOf(w, 'customer_credit', today)).toBe(B(40000));
    expect((await listPayments(w.owner, { tab: 'refunds' })).rows.map((row) => row.number)).toContain(
      refund.number,
    );
  });

  it('a credit note is refunded from the bank: Dr AR, Cr bank, and the note is applied', async () => {
    const cust = await w.customer('CRN');
    const inv = await sent(simple(cust, '80.00', addDays(today, -6)));
    const line = (await doc(inv)).lines[0]!;
    const note = await creditInvoiceLine(w.owner, inv, line.id);
    await sendInvoice(w.owner, note, { email: false });
    const refund = await refundCredit(w.owner, {
      from: { kind: 'credit_note', id: note },
      amountCents: B(8000),
      refundedOn: today,
      bankAccountId: w.account['1000']!,
      method: 'ach',
      reference: null,
      memo: null,
    });
    const lines = await w.org.query<{ account: string; debit: string; credit: string }>(
      `select a.number as account, l.debit_cents::text as debit, l.credit_cents::text as credit from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id
         join ledger.accounts a on a.id = l.account_id where e.org_id = $1 and e.source_id = $2 order by l.line_no`,
      [w.org.orgId, refund.id],
    );
    expect(lines.map((row) => [row.account, row.debit, row.credit])).toEqual([
      ['1100', '8000', '0'],
      ['1000', '0', '8000'],
    ]);
    expect(await doc(note)).toMatchObject({ status: 'applied', balanceCents: '0' });
  });

  it('a deposit of undeposited payments with a card fee posts Dr bank and fees, Cr undeposited, once', async () => {
    const cust = await w.customer('DEP');
    const one = await recordPayment(w.owner, {
      customerId: cust,
      receivedOn: addDays(today, -1),
      method: 'check',
      reference: '1',
      amountCents: B(50000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const two = await recordPayment(w.owner, {
      customerId: cust,
      receivedOn: today,
      method: 'card',
      reference: '2',
      amountCents: B(25000),
      depositToAccountId: null,
      memo: null,
      applications: [],
    });
    const before = await accountAsOf(w, 'undeposited', today);
    expect(
      await failure(
        makeDeposit(w.owner, {
          paymentIds: [one.id, two.id],
          depositedOn: addDays(today, -1),
          bankAccountId: w.account['1000']!,
          feeCents: B(0),
          feeAccountId: null,
          memo: null,
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    const id = await makeDeposit(w.owner, {
      paymentIds: [one.id, two.id],
      depositedOn: today,
      bankAccountId: w.account['1000']!,
      feeCents: B(725),
      feeAccountId: w.account['6800']!,
      memo: 'Card batch',
    });
    const lines = await w.org.query<{ account: string; debit: string; credit: string }>(
      `select a.number as account, l.debit_cents::text as debit, l.credit_cents::text as credit from ledger.journal_entries e join ledger.journal_lines l on l.entry_id = e.id
         join ledger.accounts a on a.id = l.account_id where e.org_id = $1 and e.source_type = 'deposit' and e.source_id = $2 order by l.line_no`,
      [w.org.orgId, id],
    );
    expect(lines.map((row) => [row.account, row.debit, row.credit])).toEqual([
      ['1000', '74275', '0'],
      ['6800', '725', '0'],
      ['1050', '0', '75000'],
    ]);
    expect(await accountAsOf(w, 'undeposited', today)).toBe(before - B(75000));
    expect(
      await failure(
        makeDeposit(w.owner, {
          paymentIds: [one.id],
          depositedOn: today,
          bankAccountId: w.account['1000']!,
          feeCents: B(0),
          feeAccountId: null,
          memo: null,
        }),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('write offs: above the limit a bookkeeper waits for approval; an admin approves, then reverses', async () => {
    const cust = await w.customer('WOF');
    const inv = await sent(simple(cust, '900.00', addDays(today, -60), addDays(today, -30)));
    const small = await writeOffInvoice(w.roles.bookkeeper, {
      invoiceId: inv,
      amountCents: B(30000),
      date: today,
      accountId: null,
      reason: 'Small dispute settled',
    });
    expect(small.waiting).toBe(false);
    expect(await doc(inv)).toMatchObject({
      status: 'partially_paid',
      writtenOffCents: '30000',
      balanceCents: '60000',
    });
    const big = await writeOffInvoice(w.roles.bookkeeper, {
      invoiceId: inv,
      amountCents: B(60000),
      date: today,
      accountId: null,
      reason: 'Customer closed',
    });
    expect(big.waiting).toBe(true);
    expect((await doc(inv)).balanceCents).toBe('60000');
    expect(await failure(decideWriteOff(w.roles.bookkeeper, big.id, true))).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(
      await failure(
        writeOffInvoice(w.roles.viewer, {
          invoiceId: inv,
          amountCents: B(1),
          date: today,
          accountId: null,
          reason: 'nope',
        }),
      ),
    ).toMatchObject({ code: 'FORBIDDEN' });
    await decideWriteOff(w.roles.admin, big.id, true);
    expect(await doc(inv)).toMatchObject({ status: 'paid', writtenOffCents: '90000', balanceCents: '0' });
    const [bad] = await w.org.query<{ net: string }>(
      `select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as net from ledger.journal_lines l join ledger.accounts a on a.id = l.account_id where l.org_id = $1 and a.system_key = 'bad_debt'`,
      [w.org.orgId],
    );
    expect(bad!.net).toBe('90000');
    await reverseWriteOff(w.roles.admin, big.id);
    expect(await doc(inv)).toMatchObject({ status: 'partially_paid', balanceCents: '60000' });
    expect(await failure(reverseWriteOff(w.roles.admin, big.id))).toMatchObject({ code: 'CONFLICT' });
    expect(
      await failure(
        writeOffInvoice(w.owner, {
          invoiceId: inv,
          amountCents: B(60001),
          date: today,
          accountId: null,
          reason: 'too much',
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
  });

  it('a dispute lowers the undisputed balance only; resolved with a credit note it is issued and applied', async () => {
    const cust = await w.customer('DSP');
    const id = await sent(inv1042(addDays(today, -15), cust));
    const labels = (await doc(id)).lines[2]!;
    const disputeId = await openDispute(w.owner, {
      invoiceLineId: labels.id,
      amountCents: null,
      reason: 'Labels were misprinted',
    });
    expect(await doc(id)).toMatchObject({ balanceCents: '1598566', status: 'sent' });
    expect((await doc(id)).lines[2]!.inDispute).toBe(true);
    const facts = await invoiceCollections(w.owner, id);
    expect(facts.disputedCents).toBe('11366');
    const aging = await agingAsOf(w.owner, today, cust);
    expect(aging.inDisputeCents).toBe(B(11366));
    expect(aging.openCents).toBe(B(1598566));
    // The reminder preview asks only for the undisputed rest, in its numbers and its text.
    const preview = await previewInvoiceReminder(w.owner, id);
    expect(preview).toMatchObject({ askCents: '1587200', disputedCents: '11366', balanceCents: '1598566' });
    expect(preview.text).toContain('$15,872.00');
    expect(preview.text).not.toContain('$15,985.66');
    expect(
      await failure(openDispute(w.owner, { invoiceLineId: labels.id, amountCents: null, reason: 'again' })),
    ).toMatchObject({ code: 'CONFLICT' });
    // The lines of a disputed invoice cannot change.
    const head = await doc(id);
    expect(
      await failure(editSentInvoice(w.owner, id, inv1042(addDays(today, -15), cust), head.version)),
    ).toMatchObject({ code: 'CONFLICT' });
    const resolved = await resolveDispute(w.owner, disputeId, { kind: 'credit', amountCents: B(11366) });
    expect(resolved.creditNoteNumber).toMatch(/^CN-/);
    const note = await doc(resolved.creditNoteId!);
    expect(note).toMatchObject({ status: 'applied', totalCents: '11366', taxCents: '866' });
    expect(await doc(id)).toMatchObject({
      status: 'partially_paid',
      creditedCents: '11366',
      balanceCents: '1587200',
    });
    expect((await doc(id)).lines[2]!.inDispute).toBe(false);
    expect(await previewInvoiceReminder(w.owner, id)).toMatchObject({
      askCents: '1587200',
      disputedCents: '0',
    });
    // A dropped dispute returns the amount to due.
    const second = await openDispute(w.owner, {
      invoiceLineId: (await doc(id)).lines[0]!.id,
      amountCents: B(10000),
      reason: 'Count is off',
    });
    await resolveDispute(w.owner, second, { kind: 'drop' });
    expect((await invoiceCollections(w.owner, id)).disputedCents).toBe('0');
    expect((await doc(id)).balanceCents).toBe('1587200');
  });

  it('reminders: one email per customer per day, never twice for the same offset; a promise pauses and resumes them', async () => {
    let tick = today;
    while ([0, 6].includes(weekdayOf(tick))) tick = addDays(tick, 1);
    const at = (day: string) => new Date(`${day}T10:00:00Z`);
    const cust = await w.customer('RMD');
    const late = await sent(simple(cust, '120.00', addDays(tick, -37), addDays(tick, -7)));
    const later = await sent(simple(cust, '60.00', addDays(tick, -44), addDays(tick, -14)));
    const quiet = await w.customer('QUT', []);
    await sent(simple(quiet, '10.00', addDays(tick, -37), addDays(tick, -7)));

    const first = await runReminders(w.owner, at(tick));
    const mine = await w.org.query<{ id: string; entity_id: string; subject: string }>(
      `select id, entity_id, subject from ledger.emails where org_id = $1 and kind = 'reminder' and entity_id = $2`,
      [w.org.orgId, cust],
    );
    expect(mine).toHaveLength(1);
    expect(first.queued.some((row) => row.customerId === quiet)).toBe(false);
    const sends = await w.org.query<{ invoice_id: string; rule_offset: number }>(
      `select invoice_id, rule_offset from ledger.reminder_sends where org_id = $1 and email_id = $2 order by rule_offset`,
      [w.org.orgId, mine[0]!.id],
    );
    expect(sends.map((row) => [row.invoice_id, row.rule_offset])).toEqual([
      [late, 7],
      [later, 14],
    ]);
    expect(mine[0]!.subject).toBe('Reminder: an invoice is 14 days past due');
    expect(await deliverReminder(w.owner, mine[0]!.id)).toBe('queued');
    const [kept] = await w.org.query<{ body_text: string; provider: string }>(
      `select body_text, provider from ledger.emails where id = $1`,
      [mine[0]!.id],
    );
    expect(kept!.provider).toBe('outbox');
    expect(kept!.body_text).toContain('Ana Ruiz');

    // The same day again, and the next working day: nothing (each offset once).
    await runReminders(w.owner, at(tick));
    let next = addDays(tick, 1);
    while ([0, 6].includes(weekdayOf(next))) next = addDays(next, 1);
    await runReminders(w.owner, at(next));
    expect(
      await w.org.query(`select 1 from ledger.reminder_sends where org_id = $1 and invoice_id in ($2, $3)`, [
        w.org.orgId,
        late,
        later,
      ]),
    ).toHaveLength(2);
    // The database refuses a second send of an offset.
    await expect(
      w.org.query(
        `insert into ledger.reminder_sends (org_id, invoice_id, rule_offset, sent_on) values ($1, $2, 7, $3::date + 3)`,
        [w.org.orgId, late, tick],
      ),
    ).rejects.toThrow(/reminder_sends_offset_once_key/);
    // Before 9:00 and on a weekend nothing goes out.
    const early = await runReminders(w.owner, new Date(`${tick}T08:00:00Z`));
    expect(early.emails).toBe(0);

    // A pending promise pauses reminders for its invoice; missed, they resume.
    const promised = await w.customer('PRM');
    const due = await sent(simple(promised, '75.00', addDays(tick, -37), addDays(tick, -7)));
    const promiseId = await makePromise(w.owner, {
      customerId: promised,
      invoiceIds: [due],
      promisedDate: today,
      amountCents: null,
      note: 'Paying Friday',
    });
    const paused = await runReminders(w.owner, at(tick));
    expect(paused.queued.some((row) => row.customerId === promised)).toBe(false);
    expect(await checkPromises(w.owner, addDays(today, 2))).toMatchObject({ missed: 0 });
    const outcome = await checkPromises(w.owner, addDays(today, 3));
    expect(outcome.missed).toBe(1);
    const [status] = await w.org.query<{ status: string }>(
      `select status from ledger.promises where id = $1`,
      [promiseId],
    );
    expect(status!.status).toBe('missed');
    const notes = await w.org.query(
      `select 1 from core.notification_items where app = 'ledger' and org_id = $1 and kind = 'promise.missed'`,
      [w.org.orgId],
    );
    expect(notes.length).toBeGreaterThan(0);
    await w.org.query(`delete from ledger.emails where org_id = $1 and entity_id = $2`, [
      w.org.orgId,
      promised,
    ]);
    const resumed = await runReminders(w.owner, at(tick));
    expect(resumed.queued.some((row) => row.customerId === promised)).toBe(true);

    // A promise kept by payment: the money coming in marks it kept at once.
    const keeper = await w.customer('KEP');
    const owed = await sent(simple(keeper, '40.00', addDays(today, -10)));
    const keptId = await makePromise(w.owner, {
      customerId: keeper,
      invoiceIds: [owed],
      promisedDate: addDays(today, 5),
      amountCents: null,
      note: null,
    });
    await recordPayment(w.owner, {
      customerId: keeper,
      receivedOn: today,
      method: 'check',
      reference: null,
      amountCents: B(4000),
      depositToAccountId: null,
      memo: null,
      applications: [{ invoiceId: owed, amountCents: B(4000) }],
    });
    const [keptRow] = await w.org.query<{ status: string }>(
      `select status from ledger.promises where id = $1`,
      [keptId],
    );
    expect(keptRow!.status).toBe('kept');

    // Send a reminder now: one email, no offset used.
    const manual = await sendReminderNow(w.owner, cust);
    expect(manual.invoices).toBe(2);
    expect(
      await w.org.query(`select 1 from ledger.reminder_sends where org_id = $1 and invoice_id = $2`, [
        w.org.orgId,
        late,
      ]),
    ).toHaveLength(1);
    expect(await failure(sendReminderNow(w.owner, quiet))).toMatchObject({ code: 'VALIDATION' });
  });

  it('a promise over several invoices stores each once and replaces only pending promises that share one', async () => {
    const cust = await w.customer('PRS');
    const other = await w.customer('PRO');
    const [a, b, c, e] = [
      await sent(simple(cust, '10.00', addDays(today, -20))),
      await sent(simple(cust, '20.00', addDays(today, -20))),
      await sent(simple(cust, '30.00', addDays(today, -20))),
      await sent(simple(cust, '40.00', addDays(today, -20))),
    ];
    const elsewhere = await sent(simple(other, '50.00', addDays(today, -20)));
    const promise = (customerId: string, invoiceIds: string[]) =>
      makePromise(w.owner, {
        customerId,
        invoiceIds,
        promisedDate: addDays(today, 3),
        amountCents: null,
        note: null,
      });
    const stored = async (id: string) => {
      const [row] = await w.org.query<{ status: string; ids: string[] }>(
        `select status, invoice_ids::text[] as ids from ledger.promises where id = $1`,
        [id],
      );
      return { status: row!.status, ids: [...row!.ids].sort() };
    };

    const first = await promise(cust, [a!, b!, a!]);
    const apart = await promise(cust, [e!]);
    const theirs = await promise(other, [elsewhere]);
    expect(await stored(first)).toEqual({ status: 'pending', ids: [a!, b!].sort() });

    // b is in the first promise, so it is cancelled; the one over e and the other customer's stay.
    const second = await promise(cust, [b!, c!]);
    expect(await stored(second)).toEqual({ status: 'pending', ids: [b!, c!].sort() });
    expect(await stored(first)).toEqual({ status: 'cancelled', ids: [a!, b!].sort() });
    expect(await stored(apart)).toEqual({ status: 'pending', ids: [e!] });
    expect(await stored(theirs)).toEqual({ status: 'pending', ids: [elsewhere] });
  });

  it('two payments applied to one invoice at once never overpay it', async () => {
    const cust = await w.customer('RAC');
    const inv = await sent(simple(cust, '500.00', addDays(today, -5)));
    const pay = () =>
      recordPayment(w.owner, {
        customerId: cust,
        receivedOn: today,
        method: 'ach',
        reference: null,
        amountCents: B(50000),
        depositToAccountId: null,
        memo: null,
        applications: [{ invoiceId: inv, amountCents: B(50000) }],
      });
    const results = await Promise.allSettled([pay(), pay()]);
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(await doc(inv)).toMatchObject({ status: 'paid', appliedCents: '50000', balanceCents: '0' });
  });

  it('statements: the PDF and the email agree with the aging; Collections hides nothing from readers', async () => {
    const statement = await customerStatement(w.owner, harbor, today);
    expect(statement.invoices.map((row) => row.balanceCents)).toEqual(['798566']);
    expect(statement.totalCents).toBe('798566');
    const bytes = await renderStatementPdf(statement);
    expect(bytes.byteLength).toBeGreaterThan(1000);
    const sentEmail = await emailStatement(w.owner, harbor, today);
    expect(sentEmail).toMatchObject({ status: 'queued', to: ['ap@hrb.example'] });
    const report = await agingReport(w.roles.viewer, today);
    expect(report.customers.length).toBeGreaterThan(0);
    expect(await failure(agingReport(w.roles.submitter, today))).toMatchObject({ code: 'FORBIDDEN' });
    expect(await failure(agingReport(w.roles.approver, today))).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await failure(
        recordPayment(w.roles.viewer, {
          customerId: harbor,
          receivedOn: today,
          method: 'check',
          reference: null,
          amountCents: B(1),
          depositToAccountId: null,
          memo: null,
          applications: [],
        }),
      ),
    ).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('every document keeps its stored balance equal to its rows', async () => {
    const off = await w.org.query(
      `select i.id from ledger.invoices i where i.org_id = $1 and i.status not in ('draft', 'void') and i.balance_cents <> i.total_cents
         - coalesce((select sum(a.amount_cents) from ledger.payment_applications a where a.org_id = i.org_id and a.removed_at is null and (a.invoice_id = i.id or a.credit_note_id = i.id)), 0)
         - coalesce((select sum(wo.amount_cents) from ledger.write_offs wo where wo.org_id = i.org_id and wo.invoice_id = i.id and wo.status = 'posted'), 0)
         - coalesce((select sum(p.amount_cents) from ledger.payments p where p.org_id = i.org_id and p.refund_of_credit_note_id = i.id), 0)`,
      [w.org.orgId],
    );
    expect(off).toEqual([]);
  });
});

describe.skipIf(!ready)("Home's Needs you lands on lists Collections can act on", () => {
  let w: World;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    w = await makeWorld('ledger-needs-you');
  });

  afterAll(async () => {
    await w?.org.destroy();
  });

  it('the waiting write off, the missed promise and the open dispute are listed with what to act on', async () => {
    const cust = await w.customer('NDS');
    const input: InvoiceInput = {
      customerId: cust,
      issueDate: addDays(today, -45),
      termsId: null,
      dueDate: addDays(today, -15),
      poNumber: null,
      memo: null,
      internalNote: null,
      lines: [
        {
          itemId: null,
          description: 'Storage',
          quantity: '1',
          unitPrice: '900.00',
          accountId: w.account['4100']!,
          taxRateId: null,
          serviceDate: null,
        },
        {
          itemId: null,
          description: 'Kit assembly',
          quantity: '1',
          unitPrice: '250.00',
          accountId: w.account['4000']!,
          taxRateId: null,
          serviceDate: null,
        },
      ],
    };
    const id = await createInvoiceDraft(w.owner, 'invoice', input);
    await sendInvoice(w.owner, id, { email: false });
    const invoice = await readInvoiceDocument(w.owner, id);

    const empty = await collectionsAttention(w.owner);
    expect(empty).toEqual({ writeOffsWaiting: [], promisesMissed: [], disputesOpen: [] });

    const waiting = await writeOffInvoice(w.roles.bookkeeper, {
      invoiceId: id,
      amountCents: B(60000),
      date: today,
      accountId: null,
      reason: 'Customer closed the site',
    });
    expect(waiting.waiting).toBe(true);
    await makePromise(w.owner, {
      customerId: cust,
      invoiceIds: [id],
      promisedDate: today,
      amountCents: B(50000),
      note: 'Check in the mail',
    });
    expect((await checkPromises(w.owner, addDays(today, 3))).missed).toBe(1);
    await openDispute(w.owner, {
      invoiceLineId: invoice.lines[1]!.id,
      amountCents: null,
      reason: 'Kits came short',
    });

    const needs = await needsYou(w.owner);
    const lists = await collectionsAttention(w.roles.viewer);
    expect(lists.writeOffsWaiting).toHaveLength(needs.writeOffsWaiting);
    expect(lists.promisesMissed).toHaveLength(needs.promisesMissed);
    expect(lists.disputesOpen).toHaveLength(needs.disputesOpen);
    expect(lists.writeOffsWaiting[0]).toMatchObject({
      id: waiting.id,
      invoiceNumber: invoice.number,
      customerId: cust,
      customerName: 'Customer NDS',
      amountCents: '60000',
      date: today,
      reason: 'Customer closed the site',
      askedBy: 'Collections bookkeeper',
    });
    expect(lists.promisesMissed[0]).toMatchObject({
      customerId: cust,
      promisedDate: today,
      amountCents: '50000',
      note: 'Check in the mail',
      invoiceNumbers: [invoice.number],
    });
    expect(lists.disputesOpen[0]).toMatchObject({
      invoiceNumber: invoice.number,
      lineDescription: 'Kit assembly',
      amountCents: '25000',
      reason: 'Kits came short',
    });
    expect(await failure(collectionsAttention(w.roles.submitter))).toMatchObject({ code: 'FORBIDDEN' });

    // Approved from the list, the write off leaves it and Home's count goes with it.
    await decideWriteOff(w.roles.admin, waiting.id, true);
    expect((await collectionsAttention(w.owner)).writeOffsWaiting).toEqual([]);
    expect((await needsYou(w.owner)).writeOffsWaiting).toBe(0);
  });
});

/** A small seeded random number generator (mulberry32), so a failing sequence can be replayed. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!ready)('aging equals AR for every as of date (property test)', () => {
  let w: World;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    w = await makeWorld('ledger-aging-prop');
  });

  afterAll(async () => {
    await w?.org.destroy();
  });

  for (const seed of [7, 1042, 20261201]) {
    it(`random sequence with seed ${seed}`, async () => {
      const rand = random(seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
      const start = addDays(today, -45);
      const customers = [
        await w.customer(`P${seed}A`),
        await w.customer(`P${seed}B`),
        await w.customer(`P${seed}C`),
      ];
      const dayAt = (offset: number) => addDays(start, offset);
      const invoices: { id: string; customerId: string; issue: string }[] = [];
      const payments: { id: string; customerId: string; date: string }[] = [];
      const notes: { id: string; customerId: string; issue: string }[] = [];
      const swallow = async (work: Promise<unknown>) => {
        try {
          await work;
        } catch (error) {
          if (!isDomainError(error)) throw error;
        }
      };
      for (let step = 0; step < 40; step += 1) {
        const roll = rand();
        const customerId = pick(customers);
        const day = dayAt(Math.floor(rand() * 45));
        if (roll < 0.3 || invoices.length < 3) {
          const cents = 1000 + Math.floor(rand() * 90000);
          const due = rand() < 0.5 ? null : addDays(day, Math.floor(rand() * 40));
          const id = await createInvoiceDraft(w.owner, 'invoice', {
            customerId,
            issueDate: day,
            termsId: null,
            dueDate: due,
            poNumber: null,
            memo: null,
            internalNote: null,
            lines: [
              {
                itemId: null,
                description: 'Work',
                quantity: '1',
                unitPrice: (cents / 100).toFixed(2),
                accountId: w.account['4000']!,
                taxRateId: rand() < 0.3 ? w.rateId : null,
                serviceDate: null,
              },
            ],
          });
          await sendInvoice(w.owner, id, { email: false });
          invoices.push({ id, customerId, issue: day });
        } else if (roll < 0.55) {
          const own = invoices.filter((row) => row.customerId === customerId && row.issue <= day);
          const target = own.length > 0 ? pick(own) : null;
          const amount = B(1000 + Math.floor(rand() * 60000));
          const balance = target ? B((await readInvoiceDocument(w.owner, target.id)).balanceCents) : B(0);
          const apply = target && balance > B(0) ? (amount < balance ? amount : balance) : B(0);
          await swallow(
            recordPayment(w.owner, {
              customerId,
              receivedOn: day,
              method: 'check',
              reference: null,
              amountCents: amount,
              depositToAccountId: null,
              memo: null,
              applications: apply > B(0) ? [{ invoiceId: target!.id, amountCents: apply }] : [],
            }).then((made) => payments.push({ id: made.id, customerId, date: day })),
          );
        } else if (roll < 0.65 && payments.length > 0) {
          const payment = pick(payments);
          const own = invoices.filter((row) => row.customerId === payment.customerId);
          if (own.length > 0) {
            const target = pick(own);
            const applyOn = [payment.date, target.issue, day].sort()[2]!;
            await swallow(
              applyPaymentCredit(
                w.owner,
                payment.id,
                [{ invoiceId: target.id, amountCents: B(500 + Math.floor(rand() * 20000)) }],
                applyOn,
              ),
            );
          }
        } else if (roll < 0.72 && payments.length > 0) {
          const detail = await getPaymentDetail(w.owner, pick(payments).id);
          const live = detail?.applications.filter((row) => !row.removedAt) ?? [];
          if (live.length > 0) await swallow(removeApplication(w.owner, pick(live).id));
        } else if (roll < 0.78 && invoices.length > 0) {
          const target = pick(invoices);
          await swallow(
            writeOffInvoice(w.owner, {
              invoiceId: target.id,
              amountCents: B(100 + Math.floor(rand() * 5000)),
              date: [target.issue, day].sort()[1]!,
              accountId: null,
              reason: 'Property test',
            }),
          );
        } else if (roll < 0.86 && invoices.length > 0) {
          const target = pick(invoices);
          const line = (await readInvoiceDocument(w.owner, target.id)).lines[0]!;
          await swallow(
            creditInvoiceLine(w.owner, target.id, line.id).then(async (noteId) => {
              await sendInvoice(w.owner, noteId, { email: false });
              const note = await readInvoiceDocument(w.owner, noteId);
              notes.push({ id: noteId, customerId: target.customerId, issue: note.issueDate });
              if (rand() < 0.6)
                await swallow(
                  applyCreditNote(
                    w.owner,
                    noteId,
                    target.id,
                    B(Math.max(1, Math.floor(Number(note.totalCents) * rand()))),
                  ),
                );
            }),
          );
        } else if (roll < 0.92 && notes.length > 0) {
          const note = pick(notes);
          await swallow(
            refundCredit(w.owner, {
              from: { kind: 'credit_note', id: note.id },
              amountCents: B(100 + Math.floor(rand() * 2000)),
              refundedOn: today,
              bankAccountId: w.account['1000']!,
              method: 'check',
              reference: null,
              memo: null,
            }),
          );
        } else if (roll < 0.96 && payments.length > 0) {
          const payment = pick(payments);
          await swallow(
            refundCredit(w.owner, {
              from: { kind: 'payment', id: payment.id },
              amountCents: B(100 + Math.floor(rand() * 5000)),
              refundedOn: [payment.date, day].sort()[1]!,
              bankAccountId: w.account['1000']!,
              method: 'check',
              reference: null,
              memo: null,
            }),
          );
        } else if (invoices.length > 0) {
          await swallow(voidInvoice(w.owner, pick(invoices).id, 'Property test void'));
        }
      }
      // The sequence did real work, not only refused steps.
      expect(invoices.length).toBeGreaterThan(5);
      expect(payments.length).toBeGreaterThan(2);
      for (let offset = -1; offset <= 46; offset += 1) {
        const asOf = dayAt(offset);
        const aging = await agingAsOf(w.owner, asOf);
        expect({ asOf, ar: aging.openCents - aging.creditNoteCents }).toEqual({
          asOf,
          ar: await accountAsOf(w, 'ar', asOf),
        });
        expect({ asOf, credits: aging.unappliedCents }).toEqual({
          asOf,
          credits: await accountAsOf(w, 'customer_credit', asOf),
        });
      }
    });
  }
});

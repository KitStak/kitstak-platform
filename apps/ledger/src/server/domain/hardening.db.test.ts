/**
 * Review findings of Phases 0 to 2, each proven on the real database with the guard on:
 *   1   two reversals of one manual entry at once make one
 *   2   a line break in a single line field never breaks a PDF, and one bad email never stops the rest
 *   3   a line that takes money off cannot be credited; an archived rate on a credited line is kept
 *   6   amounts past the cents bounds are refused with a field, not a database error
 *   7   a sent invoice keeps its customer; a locked workspace's public links stop
 *   9   a person without the right cannot learn that a record exists
 *   10  a recurring first run far in the past is refused
 *   11  setup problems never use up the tries; a voided invoice is never emailed; no false reply promise
 *   12  the database refuses a line added to an entry of a closed month
 */
import { randomUUID } from 'node:crypto';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routeMissing } from '@/features/routes/route-missing';
import { checkSetupImport } from '@/server/domain/setup-import';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { createTaxRate, setTaxRateArchived } from '@/server/domain/tax-rates';
import { createInvoiceDraft, creditInvoiceLine, type InvoiceInput } from '@/server/domain/invoices';
import {
  deliverInvoiceEmail,
  deliverQueuedInvoiceEmails,
  queuedInvoiceEmails,
} from '@/server/domain/invoice-email';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { editSentInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { getJournalEntry, postManualEntry, reverseManualEntry } from '@/server/domain/journal';
import { findPublicInvoice, openPublicInvoice } from '@/server/domain/public-links';
import { findRecord } from '@/server/domain/records';
import { saveRecurring } from '@/server/domain/recurring';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { renderInvoicePdf } from '@/server/pdf/invoice';
import { isDomainError, type DomainError } from '@/server/errors';
import { rightsFor, type LedgerRole } from '@/lib/permissions';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');

async function refusal(promise: Promise<unknown>): Promise<DomainError | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
}

describe.skipIf(!ready)('review findings on the database', () => {
  let org: TestOrg;
  let owner: DomainContext;
  const people = {} as Record<'approver' | 'submitter', DomainContext>;
  let customerId: string;
  let otherCustomerId: string;
  const account: Record<string, string> = {};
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

  const line = (quantity: string, unitPrice: string, taxRateId: string | null = null) => ({
    itemId: null,
    description: 'Storage',
    quantity,
    unitPrice,
    accountId: account['4100']!,
    taxRateId,
    serviceDate: null,
  });
  const input = (lines = [line('1', '100.00')], patch: Partial<InvoiceInput> = {}): InvoiceInput => ({
    customerId,
    issueDate: today,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: null,
    internalNote: null,
    lines,
    ...patch,
  });
  const sent = async (email = false, invoice = input()) => {
    const id = await createInvoiceDraft(owner, 'invoice', invoice);
    return sendInvoice(owner, id, { email });
  };
  const emailRow = async (id: string | null) =>
    (
      await org.query<{ status: string; attempts: number; error: string | null }>(
        'select status, attempts, error from ledger.emails where id = $1',
        [id],
      )
    )[0]!;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-review');
    owner = await org.member('owner', 'Review Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    for (const role of ['approver', 'submitter'] as const) {
      people[role] = await org.member('member', `Review ${role}`);
      await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        org.orgId,
        people[role].userId,
        role,
      ]);
    }
    for (const row of await org.query<{ id: string; number: string }>(
      'select id, number from ledger.accounts where org_id = $1',
      [org.orgId],
    ))
      account[row.number] = row.id;
    customerId = await createCustomer(owner, {
      ...profile,
      code: 'ONE',
      name: 'One Co',
      billingEmails: ['ap@one.example'],
    });
    otherCustomerId = await createCustomer(owner, {
      ...profile,
      code: 'TWO',
      name: 'Two Co',
      billingEmails: ['ap@two.example'],
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('1: two reversals of one entry at once make exactly one', async () => {
    for (let round = 0; round < 4; round += 1) {
      const number = await postManualEntry(owner, {
        date: today,
        memo: `Round ${round}`,
        lines: [
          { accountId: account['1000']!, debitCents: B(500), creditCents: B(0), memo: null },
          { accountId: account['3000']!, debitCents: B(0), creditCents: B(500), memo: null },
        ],
      });
      const entry = (await getJournalEntry(owner, number))!;
      const results = await Promise.allSettled([
        reverseManualEntry(owner, entry.id, today),
        reverseManualEntry(owner, entry.id, today),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'CONFLICT', message: expect.stringMatching(/already reversed/) },
      });
      expect((await getJournalEntry(owner, number))!.reversedBy).toHaveLength(1);
    }
  });

  it('1: the database itself refuses a second reversal of a manual entry, and document edits and voids still reverse', async () => {
    const [index] = await org.query<{ def: string }>(
      `select indexdef as def from pg_indexes where schemaname = 'ledger' and indexname = 'journal_entries_one_manual_reversal_key'`,
    );
    expect(index?.def).toMatch(/UNIQUE.*\(org_id, reverses_entry_id\).*manual/);
    const invoice = await sent();
    await editSentInvoice(
      owner,
      invoice.id,
      input([line('1', '90.00')]),
      (await readInvoiceDocument(owner, invoice.id)).version,
    );
    await editSentInvoice(
      owner,
      invoice.id,
      input([line('1', '80.00')]),
      (await readInvoiceDocument(owner, invoice.id)).version,
    );
    await voidInvoice(owner, invoice.id, 'Not needed');
    expect((await readInvoiceDocument(owner, invoice.id)).status).toBe('void');
  });

  it('2: renders a document whose single line fields hold line breaks, and refuses them when typed or imported', async () => {
    const id = await createInvoiceDraft(owner, 'invoice', input());
    // Rows from another app or an older save: every printed field with a break in it.
    await org.query(`update ledger.invoices set po_number = E'PO\\n1' where id = $1`, [id]);
    const doc = await readInvoiceDocument(owner, id);
    const broken = {
      ...doc,
      poNumber: 'PO\n1',
      termsName: 'Net\r\n30',
      number: 'INV\n1',
      customer: {
        ...doc.customer,
        name: 'A\nB',
        billingContactName: 'C\nD',
        billingAddress: { line1: '1\nDock' },
      },
      shop: { ...doc.shop, name: 'S\nhop', address: { city: 'A\nustin' } },
      taxByRate: [{ taxRateId: 'x', name: 'T\nax', rateMillionths: 1, baseCents: '1', taxCents: '0' }],
    };
    expect(Buffer.from((await renderInvoicePdf(broken)).slice(0, 5)).toString()).toBe('%PDF-');
    expect(
      await refusal(createInvoiceDraft(owner, 'invoice', input(undefined, { poNumber: 'PO\n1' }))),
    ).toMatchObject({ code: 'VALIDATION', fields: { poNumber: expect.any(String) } });
    expect(
      await refusal(
        createCustomer(owner, { ...profile, code: 'BRK', name: 'Broken\nName', billingEmails: [] }),
      ),
    ).toMatchObject({ code: 'VALIDATION', fields: { name: expect.any(String) } });
    expect(
      await refusal(
        createCustomer(owner, {
          ...profile,
          code: 'BRK',
          name: 'Ok',
          billingEmails: [],
          billingAddress: { line1: '1\nDock' },
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    expect(
      await refusal(
        createTaxRate(owner, { name: 'City\nrate', rateMillionths: 1000, accountId: null, agency: null }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
    const check = await checkSetupImport(owner, {
      stream: 'customers',
      fileName: 'customers.csv',
      text: 'customer_code,name,notes\nCSV,"Two\nLines","A note\nmay have them"\nOK,Fine,"A note\nmay have them"\n',
    });
    expect(check.counts).toMatchObject({ create: 1, error: 1, total: 2 });
  });

  it('2: one email that cannot be made never stops the ones after it', async () => {
    const bad = await sent(true);
    const good = await sent(true);
    await org.query(`update ledger.emails set created_at = now() - interval '9 minutes' where id = $1`, [
      bad.emailId,
    ]);
    await org.query(`update ledger.emails set created_at = now() - interval '5 minutes' where id = $1`, [
      good.emailId,
    ]);
    // The bad one points at a document that is gone.
    await org.query(`update ledger.emails set entity_id = $2 where id = $1`, [bad.emailId, randomUUID()]);
    vi.stubEnv('RESEND_API_KEY', 're_test_only');
    vi.stubEnv('EMAIL_CUSTOMER_SENDS', 'on');
    vi.stubEnv('EMAIL_FROM', 'Ledger <ledger@example.test>');
    vi.stubEnv('EMAIL_PROVIDER', '');
    vi.stubGlobal('fetch', async () => new Response('{"id":"m"}', { status: 200 }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const run = await deliverQueuedInvoiceEmails(owner);
      expect(run).toEqual({ tried: 2, failures: 1 });
      expect((await emailRow(good.emailId)).status).toBe('sent');
      expect(await emailRow(bad.emailId)).toMatchObject({
        status: 'queued',
        attempts: 1,
        error: expect.any(String),
      });
      for (let i = 0; i < 7; i += 1) await deliverQueuedInvoiceEmails(owner);
      expect((await emailRow(bad.emailId)).status).toBe('failed');
      expect(await queuedInvoiceEmails(owner)).not.toContain(bad.emailId);
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('RESEND_API_KEY', '');
    }
  });

  it('3: refuses to credit a line that takes money off, and keeps a rate archived since the invoice', async () => {
    const rate = await createTaxRate(owner, {
      name: 'Old city 5%',
      rateMillionths: 50_000,
      accountId: null,
      agency: null,
    });
    const invoice = await sent(false, input([line('2', '100.00', rate), line('-1', '10.00')]));
    const lines = (await readInvoiceDocument(owner, invoice.id)).lines;
    expect(await refusal(creditInvoiceLine(owner, invoice.id, lines[1]!.id))).toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/takes money off/),
    });
    await setTaxRateArchived(owner, rate, true);
    const note = await readInvoiceDocument(owner, await creditInvoiceLine(owner, invoice.id, lines[0]!.id));
    expect(note).toMatchObject({ subtotalCents: '20000', taxCents: '1000' });
    // Only the credited line's own rate is let through: a new invoice still refuses it.
    expect(
      await refusal(createInvoiceDraft(owner, 'invoice', input([line('1', '1.00', rate)]))),
    ).toMatchObject({ code: 'VALIDATION' });
  });

  it('6: refuses a line or a total past the cents bounds with a field', async () => {
    expect(
      await refusal(createInvoiceDraft(owner, 'invoice', input([line('99999999', '999999.99')]))),
    ).toMatchObject({ code: 'VALIDATION', fields: { 'lines.0.quantity': expect.any(String) } });
    expect(
      await refusal(createInvoiceDraft(owner, 'invoice', input([line('-99999999', '999999.99')]))),
    ).toMatchObject({ code: 'VALIDATION' });
    const most = line('99999', '999999.99');
    expect(await refusal(createInvoiceDraft(owner, 'invoice', input([most, most])))).toMatchObject({
      code: 'VALIDATION',
      fields: { lines: expect.any(String) },
    });
    const template = {
      customerId,
      name: 'Too much',
      cadence: 'weekly' as const,
      weekday: 1,
      dayOfMonth: null,
      lastDay: false,
      monthOfQuarter: null,
      startDate: today,
      endDate: null,
      termsId: null,
      memo: null,
    };
    expect(
      await refusal(saveRecurring(owner, null, { ...template, lines: [most, most] }, null)),
    ).toMatchObject({ code: 'VALIDATION', fields: { lines: expect.any(String) } });
  });

  it('7b: a sent invoice keeps its customer, and its link keeps showing that customer', async () => {
    const invoice = await sent();
    const version = (await readInvoiceDocument(owner, invoice.id)).version;
    expect(
      await refusal(
        editSentInvoice(owner, invoice.id, input(undefined, { customerId: otherCustomerId }), version),
      ),
    ).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/Void it and make a new one/) });
    expect((await openPublicInvoice(invoice.token, 'page'))!.view.customerName).toBe('One Co');
  });

  it('7a: a locked workspace turns its links off, only while it is locked, and a void one keeps its stamp', async () => {
    const invoice = await sent();
    await voidInvoice(owner, invoice.id, 'Made twice');
    expect((await openPublicInvoice(invoice.token, 'page'))!.view).toMatchObject({
      status: 'void',
      balanceCents: '0',
    });
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      expect(await findPublicInvoice(invoice.token)).toBeNull();
      await org.query(
        `insert into core.entitlements (org_id, module, status, source) values ($1, 'ledger', 'active', 'manual')`,
        [org.orgId],
      );
      clearEntitlementsCache(org.orgId);
      expect(await findPublicInvoice(invoice.token)).not.toBeNull();
    } finally {
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'ledger'`, [org.orgId]);
      clearEntitlementsCache(org.orgId);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    }
  });

  it('9: a person without the right gets the same answer for a record that exists and one that does not', async () => {
    const invoice = await sent();
    const rights = (role: LedgerRole) => rightsFor(role);
    for (const role of ['approver', 'submitter'] as const) {
      for (const path of ['/invoices/%', '/customers/%', '/journal/%', '/payments/%', '/import/%']) {
        const real = path.startsWith('/customers')
          ? customerId
          : path.startsWith('/journal')
            ? invoice.entryNumber
            : invoice.id;
        expect(
          await routeMissing(people[role], path.replace('%', real), rights(role)),
          `${role} ${path}`,
        ).toBe(await routeMissing(people[role], path.replace('%', randomUUID()), rights(role)));
      }
      expect(await findRecord(people[role], 'invoice', invoice.id), role).toBeNull();
      expect(await findRecord(people[role], 'customer', customerId), role).toBeNull();
    }
    // A submitter's own expense is theirs; someone else's is not there.
    const expense = async (by: DomainContext) =>
      (
        await org.query<{ id: string }>(
          `insert into ledger.expenses (org_id, kind, spent_on, submitted_by, amount_cents) values ($1, 'reimbursement', current_date, $2, 0) returning id`,
          [org.orgId, by.userId],
        )
      )[0]!.id;
    const mine = await expense(people.submitter);
    const theirs = await expense(owner);
    expect(await routeMissing(people.submitter, `/expenses/${mine}`, rights('submitter'))).toBe(false);
    expect(await routeMissing(people.submitter, `/expenses/${theirs}`, rights('submitter'))).toBe(true);
    expect(await routeMissing(owner, `/expenses/${theirs}`, rights('owner'))).toBe(false);
    expect(await routeMissing(owner, `/invoices/${invoice.number}`, rights('owner'))).toBe(false);
    expect(await routeMissing(owner, '/invoices/NOPE', rights('owner'))).toBe(true);
    expect(await routeMissing(owner, '/import/opening', rights('owner'))).toBe(false);
    expect(await routeMissing(owner, '/import/new', rights('owner'))).toBe(false);
  });

  it('10: refuses a recurring first run far in the past, and takes a recent one', async () => {
    const template = (startDate: string) =>
      saveRecurring(
        owner,
        null,
        {
          customerId,
          name: 'Backdated',
          cadence: 'weekly',
          weekday: 1,
          dayOfMonth: null,
          lastDay: false,
          monthOfQuarter: null,
          startDate,
          endDate: null,
          termsId: null,
          memo: null,
          lines: [line('1', '1.00')],
        },
        null,
      );
    expect(await refusal(template('2019-01-01'))).toMatchObject({
      code: 'VALIDATION',
      fields: { startDate: expect.any(String) },
    });
    expect(await refusal(template(addDays(today, -93)))).toMatchObject({ code: 'VALIDATION' });
    expect(await refusal(template(addDays(today, -60)))).toBeNull();
  });

  it('11: key, sender and rate problems never use up the tries; a refusal of the mail itself does', async () => {
    const invoice = await sent(true);
    vi.stubEnv('RESEND_API_KEY', 're_test_only');
    vi.stubEnv('EMAIL_CUSTOMER_SENDS', 'on');
    vi.stubEnv('EMAIL_FROM', 'Ledger <ledger@example.test>');
    vi.stubEnv('EMAIL_PROVIDER', '');
    let status = 401;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response('{"message":"no"}', { status });
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (status of [401, 403, 429, 401, 403, 429, 401, 403, 429, 401])
        await deliverInvoiceEmail(owner, invoice.emailId!, invoice.token);
      expect(await emailRow(invoice.emailId)).toMatchObject({ status: 'queued', attempts: 0 });
      status = 500;
      await deliverInvoiceEmail(owner, invoice.emailId!, invoice.token);
      expect(await emailRow(invoice.emailId)).toMatchObject({ status: 'queued', attempts: 1 });
      status = 422;
      await deliverInvoiceEmail(owner, invoice.emailId!, invoice.token);
      expect((await emailRow(invoice.emailId)).status).toBe('failed');
      // Replies go to EMAIL_REPLY_TO (KitStak), not the shop: the mail must not say otherwise.
      expect(JSON.stringify(bodies)).not.toMatch(/Reply to this email/i);
      expect(bodies.every((body) => !('reply_to' in body))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('RESEND_API_KEY', '');
    }
  });

  it('11: an invoice voided before its email left is never sent', async () => {
    const invoice = await sent(true);
    await voidInvoice(owner, invoice.id, 'Wrong customer');
    vi.stubEnv('RESEND_API_KEY', 're_test_only');
    vi.stubEnv('EMAIL_CUSTOMER_SENDS', 'on');
    vi.stubEnv('EMAIL_FROM', 'Ledger <ledger@example.test>');
    vi.stubEnv('EMAIL_PROVIDER', '');
    const calls = vi.fn(async () => new Response('{"id":"m"}', { status: 200 }));
    vi.stubGlobal('fetch', calls);
    try {
      await deliverInvoiceEmail(owner, invoice.emailId!, invoice.token);
      expect(calls).not.toHaveBeenCalled();
      expect(await emailRow(invoice.emailId)).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(/void/i),
      });
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('RESEND_API_KEY', '');
    }
  });

  it('12: the database refuses lines added to an entry of a closed month; balance and purge still work', async () => {
    const number = await postManualEntry(owner, {
      date: today,
      memo: 'Open month',
      lines: [
        { accountId: account['1000']!, debitCents: B(700), creditCents: B(0), memo: null },
        { accountId: account['3000']!, debitCents: B(0), creditCents: B(700), memo: null },
      ],
    });
    const entry = (await getJournalEntry(owner, number))!;
    const add = (no: number, debit: number, credit: number, purge = '') =>
      org
        .query(
          `with p as (select set_config('ledger.allow_purge', '${purge}', true)) insert into ledger.journal_lines (org_id, entry_id, line_no, account_id, debit_cents, credit_cents, entry_date, period_month)
                 select $1, $2, n + $4, $3::uuid, d, c, current_date, current_date from p, (values (0, ${debit}::bigint, ${credit}::bigint), (1, ${credit}::bigint, ${debit}::bigint)) v(n, d, c)`,
          [org.orgId, entry.id, account['1000'], no],
        )
        .then(
          () => null,
          (error: { code: string }) => error.code,
        );
    await org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, date_trunc('month', $2::date)::date, 'closed', now())`,
      [org.orgId, today],
    );
    try {
      expect(await add(10, 5, 0)).toBe('KL003');
      expect(await add(20, 5, 0, 'on')).toBeNull();
    } finally {
      await org.query(
        `update ledger.periods set status = 'open', reopened_at = now(), reopen_reason = 'test' where org_id = $1`,
        [org.orgId],
      );
    }
    expect(await add(30, 5, 0)).toBeNull();
    const unbalanced = await org
      .query(
        `insert into ledger.journal_lines (org_id, entry_id, line_no, account_id, debit_cents, credit_cents, entry_date, period_month) values ($1, $2, 99, $3, 5, 0, current_date, current_date)`,
        [org.orgId, entry.id, account['1000']],
      )
      .then(
        () => null,
        (error: { code: string }) => error.code,
      );
    expect(unbalanced).toBe('KL001');
  });
});

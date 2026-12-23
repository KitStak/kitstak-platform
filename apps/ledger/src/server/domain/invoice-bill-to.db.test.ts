/**
 * AF-32: a sent invoice keeps who it was made out to. Editing the customer later changes drafts
 * and new paper only; the header of an invoice already sent (detail, PDF, email, view link, list)
 * stays as it was sent. A row sent before the copy existed reads the customer live, and the
 * migration backfill copies today's customer onto those rows once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { drawn } from '@/test/pdf';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer, getCustomer, updateCustomer, type CustomerInput } from '@/server/domain/customers';
import { createInvoiceDraft, type InvoiceInput } from '@/server/domain/invoices';
import { checkDocImport, commitImport } from '@/server/domain/doc-import';
import { setOpeningDate } from '@/server/domain/opening';
import { addMonths } from '@/lib/calc/close';
import { monthEnd } from '@/lib/calc/accrual';
import { factsOf } from '@/server/domain/invoice-email';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import { editSentInvoice, resendInvoice, sendInvoice, voidInvoice } from '@/server/domain/invoice-posting';
import { getInvoiceDetail, listInvoices } from '@/server/domain/invoice-reads';
import { openPublicInvoice } from '@/server/domain/public-links';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { renderInvoicePdf } from '@/server/pdf/invoice';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const MIGRATION = path.join(__dirname, '../../../drizzle/0018_ledger_invoice_bill_to.sql');

const OLD: CustomerInput = {
  code: 'BLU',
  name: 'Bluebird Goods',
  phone: null,
  billingContactName: 'Ana Ruiz',
  billingEmails: ['ap@bluebird.example'],
  billingAddress: { line1: '1 Dock St', city: 'Austin', region: 'TX', postalCode: '78701', country: 'US' },
  termsId: null,
  defaultTaxRateId: null,
  taxExempt: false,
  exemptionNote: null,
  remindersEnabled: true,
  notes: null,
};

// The code of a customer in use never changes (customers.ts), so only the rest moves.
const NEW: CustomerInput = {
  ...OLD,
  name: 'Bluebird Holdings',
  billingContactName: 'Sam Lee',
  billingEmails: ['pay@bluebird.example'],
  billingAddress: {
    line1: '900 Harbor Way',
    city: 'Denver',
    region: 'CO',
    postalCode: '80202',
    country: 'US',
  },
};

describe.skipIf(!ready)('an issued invoice keeps its customer header (AF-32)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let customerId: string;
  let revenue: string;

  const input = (amount: string): InvoiceInput => ({
    customerId,
    issueDate: today,
    termsId: null,
    dueDate: null,
    poNumber: null,
    memo: null,
    internalNote: null,
    lines: [
      {
        itemId: null,
        description: 'Storage',
        quantity: '1',
        unitPrice: amount,
        accountId: revenue,
        taxRateId: null,
        serviceDate: null,
      },
    ],
  });

  async function editCustomer(to: CustomerInput) {
    const now = await getCustomer(owner, customerId);
    await updateCustomer(owner, customerId, to, now.version);
  }

  /** Makes a sent row look like one from before 0018: no copy. Needs the switch of takeBillTo (0032). */
  async function forgetCopy(id: string) {
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('ledger.retake_bill_to', 'on', true)`);
      await client.query(
        `update ledger.invoices set bill_to_code = null, bill_to_name = null, bill_to_contact = null, bill_to_emails = null, bill_to_address = null
          where org_id = $1 and id = $2`,
        [org.orgId, id],
      );
      await client.query('commit');
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    vi.stubEnv('RESEND_API_KEY', '');
    org = await createTestOrg('ledger-bill-to');
    owner = await org.member('owner', 'Bill To Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    [{ id: revenue }] = (await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4100'`,
      [org.orgId],
    )) as [{ id: string }];
  });

  afterAll(async () => {
    await org?.destroy();
  });

  it('keeps the name, contact and address it was sent with on every reader, while drafts and new mail follow the customer', async () => {
    customerId = await createCustomer(owner, OLD);
    const issuedId = await createInvoiceDraft(owner, 'invoice', input('120.00'));
    const sent = await sendInvoice(owner, issuedId, { email: true });
    const noteId = await createInvoiceDraft(owner, 'credit_note', input('20.00'));
    await sendInvoice(owner, noteId, { email: false });
    const draftId = await createInvoiceDraft(owner, 'invoice', input('75.00'));

    await editCustomer(NEW);

    // The detail read model and the document behind the PDF, the email and the view link.
    for (const id of [issuedId, noteId]) {
      const doc = await readInvoiceDocument(owner, id);
      expect(doc.customer).toMatchObject({
        id: customerId,
        code: 'BLU',
        name: 'Bluebird Goods',
        billingContactName: 'Ana Ruiz',
        billingAddress: OLD.billingAddress,
        sentTo: ['ap@bluebird.example'],
        // Where Resend and reminders go: the customer's emails of today.
        billingEmails: ['pay@bluebird.example'],
      });
    }
    const detail = await getInvoiceDetail(owner, sent.number);
    expect(detail!.doc.customer.name).toBe('Bluebird Goods');

    // The PDF and the email words.
    const doc = await readInvoiceDocument(owner, issuedId);
    const words = await drawn(await renderInvoicePdf(doc));
    expect(words).toContain('Bluebird Goods');
    expect(words).toContain('Ana Ruiz');
    expect(words).toContain('1 Dock St');
    expect(words).not.toContain('Bluebird Holdings');
    expect(words).not.toContain('900 Harbor Way');
    // Mail sent now greets the contact of today; the paper keeps the header it was sent with.
    expect(factsOf(doc).customerName).toBe('Sam Lee');
    const [first] = await org.query<{ body_text: string }>(
      `select body_text from ledger.emails where org_id = $1 and id = $2`,
      [org.orgId, sent.emailId],
    );
    expect(first!.body_text).toContain('Hello Ana Ruiz,');

    // The customer's view link.
    const view = await openPublicInvoice(sent.token, 'page');
    expect(view!.view.customerName).toBe('Bluebird Goods');

    // The invoice list shows it as sent, and finds it by the old and the new name.
    const listed = await listInvoices(owner, { tab: 'all', customerId });
    expect(listed.rows.find((row) => row.id === issuedId)!.customerName).toBe('Bluebird Goods');
    for (const q of ['Bluebird Goods', 'Bluebird Holdings'])
      expect((await listInvoices(owner, { tab: 'all', q })).rows.map((row) => row.id)).toContain(issuedId);

    // Resend is the same paper, to the customer's emails of today, greeting the contact of today.
    const again = await resendInvoice(owner, issuedId);
    const [mail] = await org.query<{ to: string[]; body_text: string }>(
      `select "to", body_text from ledger.emails where org_id = $1 and id = $2`,
      [org.orgId, again.emailId],
    );
    expect(mail!.to).toEqual(['pay@bluebird.example']);
    expect(mail!.body_text).toContain('Hello Sam Lee,');

    // A draft reads the customer as it is now.
    const draft = await readInvoiceDocument(owner, draftId);
    expect(draft.customer).toMatchObject({
      name: 'Bluebird Holdings',
      billingContactName: 'Sam Lee',
      billingAddress: NEW.billingAddress,
      sentTo: null,
    });
    expect(listed.rows.find((row) => row.id === draftId)!.customerName).toBe('Bluebird Holdings');

    // Sending the draft now copies the customer of today onto it.
    await sendInvoice(owner, draftId, { email: false });
    await editCustomer({ ...NEW, name: 'Bluebird Three' });
    expect((await readInvoiceDocument(owner, draftId)).customer.name).toBe('Bluebird Holdings');
  });

  it('makes a changed invoice that goes out again out to the customer as they are now, and keeps it when not sent', async () => {
    customerId = await createCustomer(owner, { ...OLD, code: 'EDT', name: 'Edit Goods' });
    const id = await createInvoiceDraft(owner, 'invoice', input('50.00'));
    await sendInvoice(owner, id, { email: false });
    await editCustomer({ ...NEW, code: 'EDT', name: 'Edit Holdings' });

    let doc = await readInvoiceDocument(owner, id);
    await editSentInvoice(owner, id, input('55.00'), doc.version);
    doc = await readInvoiceDocument(owner, id);
    expect(doc.customer.name).toBe('Edit Goods');
    expect(doc.customer.billingAddress).toEqual(OLD.billingAddress);

    await editSentInvoice(owner, id, input('60.00'), doc.version, { resend: true });
    doc = await readInvoiceDocument(owner, id);
    expect(doc.customer).toMatchObject({
      name: 'Edit Holdings',
      billingContactName: 'Sam Lee',
      billingAddress: NEW.billingAddress,
      sentTo: ['pay@bluebird.example'],
    });
  });

  it('takes the copy on the open invoices import', async () => {
    customerId = await createCustomer(owner, { ...OLD, code: 'OPN', name: 'Opening Goods' });
    const month = addMonths(today.slice(0, 7), -3);
    await setOpeningDate(owner, monthEnd(month));
    const checked = await checkDocImport(owner, {
      stream: 'open_invoices',
      fileName: 'ar.csv',
      text: `Num,Customer,Date,Due,Amount,Open balance\n9042,OPN,${month}-05,${month}-20,300.00,300.00\n`,
      options: { expectedCents: '30000' },
    });
    expect(checked.counts).toMatchObject({ create: 1, error: 0 });
    await commitImport(owner, checked.batchId, { skipBadRows: false });
    const [{ id }] = (await org.query<{ id: string }>(
      `select id from ledger.invoices where org_id = $1 and number = '9042'`,
      [org.orgId],
    )) as [{ id: string }];
    await editCustomer({ ...NEW, code: 'OPN', name: 'Opening Holdings' });
    expect((await readInvoiceDocument(owner, id)).customer).toMatchObject({
      code: 'OPN',
      name: 'Opening Goods',
      billingContactName: 'Ana Ruiz',
      billingAddress: OLD.billingAddress,
      sentTo: ['ap@bluebird.example'],
    });
  });

  it('copies only the name of a customer Ledger has no profile for, and every reader still works', async () => {
    // A customer another app made, with no ledger.customer_profiles row.
    const [{ id: sharedId }] = (await org.query<{ id: string }>(
      `insert into core.customers (org_id, code, name) values ($1, 'SHR', 'Shared Only') returning id`,
      [org.orgId],
    )) as [{ id: string }];
    customerId = sharedId;
    const id = await createInvoiceDraft(owner, 'invoice', input('15.00'));
    const sent = await sendInvoice(owner, id, { email: false });
    const [copy] = await org.query(
      `select bill_to_code as code, bill_to_name as name, bill_to_contact as contact, bill_to_emails as emails, bill_to_address as address
         from ledger.invoices where org_id = $1 and id = $2`,
      [org.orgId, id],
    );
    expect(copy).toEqual({ code: 'SHR', name: 'Shared Only', contact: null, emails: [], address: null });
    const doc = await readInvoiceDocument(owner, id);
    expect(doc.customer).toMatchObject({
      name: 'Shared Only',
      billingContactName: null,
      billingAddress: null,
      billingEmails: [],
      sentTo: [],
    });
    const words = await drawn(await renderInvoicePdf(doc));
    expect(words).toContain('Shared Only');
    expect(words).not.toContain('null');
    expect(factsOf(doc).customerName).toBe('Shared Only');
    expect((await getInvoiceDetail(owner, sent.number))!.doc.customer.name).toBe('Shared Only');
    expect((await openPublicInvoice(sent.token, 'page'))!.view.customerName).toBe('Shared Only');
    const listed = await listInvoices(owner, { tab: 'all', customerId });
    expect(listed.rows.find((row) => row.id === id)!.customerName).toBe('Shared Only');
  });

  it('refuses any other rewrite of the header of an issued invoice, and a void keeps it (DB-09, 0032)', async () => {
    customerId = await createCustomer(owner, { ...OLD, code: 'LCK', name: 'Lock Goods' });
    const id = await createInvoiceDraft(owner, 'invoice', input('35.00'));
    const draftId = await createInvoiceDraft(owner, 'invoice', input('36.00'));
    await sendInvoice(owner, id, { email: false });
    const header = () =>
      org.query(
        `select bill_to_code as code, bill_to_name as name, bill_to_contact as contact, bill_to_emails as emails, bill_to_address as address
           from ledger.invoices where org_id = $1 and id = $2`,
        [org.orgId, id],
      );
    const issued = await header();
    expect(issued).toEqual([
      {
        code: 'LCK',
        name: 'Lock Goods',
        contact: 'Ana Ruiz',
        emails: ['ap@bluebird.example'],
        address: OLD.billingAddress,
      },
    ]);

    // The month is open, so the closed month guard (KL003) is not what refuses these.
    for (const change of [
      `bill_to_name = 'Someone Else'`,
      `bill_to_address = '{"line1":"2 Other St"}'::jsonb`,
      `bill_to_emails = '{other@example.com}'`,
      `bill_to_contact = null`,
      `bill_to_code = null, bill_to_name = null`,
    ])
      await expect(
        org.query(`update ledger.invoices set ${change} where org_id = $1 and id = $2`, [org.orgId, id]),
      ).rejects.toMatchObject({ code: 'KL011', message: 'bill_to_locked' });
    expect(await header()).toEqual(issued);

    // Other columns of the row still move, and a draft has no copy to protect.
    await org.query(`update ledger.invoices set memo = 'Thanks' where org_id = $1 and id = $2`, [
      org.orgId,
      id,
    ]);
    await org.query(`update ledger.invoices set bill_to_name = null where org_id = $1 and id = $2`, [
      org.orgId,
      draftId,
    ]);

    await editCustomer({ ...NEW, code: 'LCK', name: 'Lock Holdings' });
    await voidInvoice(owner, id, 'Sent by mistake');
    expect(await header()).toEqual(issued);
    expect((await readInvoiceDocument(owner, id)).customer).toMatchObject({
      name: 'Lock Goods',
      billingAddress: OLD.billingAddress,
    });
  });

  it('reads the customer live for an invoice sent before the copy existed', async () => {
    customerId = await createCustomer(owner, { ...OLD, code: 'PRE', name: 'Before Goods' });
    const id = await createInvoiceDraft(owner, 'invoice', input('30.00'));
    await sendInvoice(owner, id, { email: false });
    await forgetCopy(id);
    await editCustomer({ ...NEW, code: 'PRE', name: 'Before Holdings' });
    const doc = await readInvoiceDocument(owner, id);
    expect(doc.customer).toMatchObject({
      code: 'PRE',
      name: 'Before Holdings',
      billingContactName: 'Sam Lee',
      billingAddress: NEW.billingAddress,
      sentTo: null,
    });
    const listed = await listInvoices(owner, { tab: 'all', customerId });
    expect(listed.rows.find((row) => row.id === id)!.customerName).toBe('Before Holdings');
  });

  it('backfills issued rows from the customer of today once, and a second run changes nothing', async () => {
    customerId = await createCustomer(owner, { ...OLD, code: 'BKF', name: 'Backfill Goods' });
    const sentId = await createInvoiceDraft(owner, 'invoice', input('40.00'));
    await sendInvoice(owner, sentId, { email: false });
    const draftId = await createInvoiceDraft(owner, 'invoice', input('41.00'));
    const statements = fs
      .readFileSync(MIGRATION, 'utf8')
      .split(/^\s*-->\s*statement-breakpoint\s*$/m)
      .map((statement) => statement.trim())
      .filter(Boolean);
    const snapshot = async (client: pg.Client, id: string) =>
      (
        await client.query<{
          code: string | null;
          name: string | null;
          contact: string | null;
          emails: string[] | null;
          address: unknown;
        }>(
          `select bill_to_code as code, bill_to_name as name, bill_to_contact as contact, bill_to_emails as emails, bill_to_address as address
             from ledger.invoices where org_id = $1 and id = $2`,
          [org.orgId, id],
        )
      ).rows[0]!;

    // One transaction, rolled back: the run never touches another suite's rows for good.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    try {
      await client.query('begin');
      // A row from before 0018: only the switch of takeBillTo lets the copy be taken away (0032).
      await client.query(`select set_config('ledger.retake_bill_to', 'on', true)`);
      await client.query(
        `update ledger.invoices set bill_to_code = null, bill_to_name = null, bill_to_contact = null, bill_to_emails = null, bill_to_address = null
          where org_id = $1 and id = $2`,
        [org.orgId, sentId],
      );
      await client.query(`select set_config('ledger.retake_bill_to', 'off', true)`);
      await client.query(`update core.customers set name = 'Backfill Today' where org_id = $1 and id = $2`, [
        org.orgId,
        customerId,
      ]);
      // Deferred checks fire now, so the ALTERs of the run do not meet pending trigger events.
      await client.query('set constraints all immediate');
      for (const statement of statements) await client.query(statement);
      const first = {
        code: 'BKF',
        name: 'Backfill Today',
        contact: 'Ana Ruiz',
        emails: ['ap@bluebird.example'],
        address: OLD.billingAddress,
      };
      expect(await snapshot(client, sentId)).toEqual(first);
      expect((await snapshot(client, draftId)).name).toBeNull();

      await client.query(`update core.customers set name = 'Backfill Later' where org_id = $1 and id = $2`, [
        org.orgId,
        customerId,
      ]);
      // Deferred checks fire now, so the ALTERs of the run do not meet pending trigger events.
      await client.query('set constraints all immediate');
      for (const statement of statements) await client.query(statement);
      expect(await snapshot(client, sentId)).toEqual(first);
      expect((await snapshot(client, draftId)).name).toBeNull();
    } finally {
      await client.query('rollback').catch(() => undefined);
      await client.end();
    }
  });
});

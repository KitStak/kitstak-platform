/**
 * CFG-10, N-1 (CONFIGURATION_MATRIX.md 4.3), the Ledger part: a record id of another workspace reads
 * as missing, takes no change and cannot be put in a link field. Two throwaway workspaces, through the
 * domain functions the screens and routes call.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { createCustomer, getCustomer, listCustomers, updateCustomer } from '@/server/domain/customers';
import { getInvoiceDetail, listInvoices } from '@/server/domain/invoice-reads';
import { createInvoiceDraft, deleteInvoiceDraft, updateInvoiceDraft } from '@/server/domain/invoices';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { archiveVendor, createVendor, getVendor } from '@/server/domain/vendors';

const ready = await databaseReady();
const missing = { code: 'NOT_FOUND' };

describe.skipIf(!ready)("N-1: another workspace's record ids in Ledger", { timeout: 30_000 }, () => {
  interface Books {
    readonly org: TestOrg;
    readonly owner: DomainContext;
    readonly account: string;
    readonly customer: string;
    readonly vendor: string;
    readonly invoice: string;
  }
  let mine: Books;
  let theirs: Books;

  const customerInput = (code: string) => ({
    code,
    name: `Customer ${code}`,
    phone: null,
    billingContactName: null,
    billingAddress: null,
    billingEmails: [],
    termsId: null,
    defaultTaxRateId: null,
    taxExempt: false,
    exemptionNote: null,
    remindersEnabled: true,
    notes: null,
  });
  const invoiceInput = (customerId: string, accountId: string) => ({
    customerId,
    issueDate: '2026-11-02',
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
        unitPrice: '10.00',
        accountId,
        taxRateId: null,
        serviceDate: null,
      },
    ],
  });

  async function books(label: string, code: string): Promise<Books> {
    const org = await createTestOrg(label);
    const owner = await org.member('owner', `Owner ${code}`);
    await ensureLedgerSetup(org.orgId);
    const [row] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '4000'`,
      [org.orgId],
    );
    const account = row!.id;
    const customer = await createCustomer(owner, customerInput(code));
    const vendor = await createVendor(owner, {
      name: `Vendor ${code}`,
      kinds: ['supplier'],
      email: null,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: null,
      tracks1099: false,
      w9OnFile: false,
    });
    const invoice = await createInvoiceDraft(owner, 'invoice', invoiceInput(customer, account));
    return { org, owner, account, customer, vendor, invoice };
  }
  const invoiceCount = async (b: Books) =>
    (
      await b.org.query<{ n: number }>(
        'select count(*)::int as n from ledger.invoices where org_id = $1 and deleted_at is null',
        [b.org.orgId],
      )
    )[0]!.n;

  beforeAll(async () => {
    mine = await books('ledger-other-a', 'MINE');
    theirs = await books('ledger-other-b', 'THEIRS');
  }, 120_000);
  afterAll(async () => {
    await mine?.org.destroy();
    await theirs?.org.destroy();
  }, 60_000);

  it('N-1: reads as missing and is in no list', async () => {
    await expect(getCustomer(mine.owner, theirs.customer)).rejects.toMatchObject(missing);
    await expect(getVendor(mine.owner, theirs.vendor)).rejects.toMatchObject(missing);
    // The route turns "no such invoice" (null) into a 404.
    expect(await getInvoiceDetail(mine.owner, theirs.invoice)).toBeNull();
    expect((await getInvoiceDetail(theirs.owner, theirs.invoice))?.doc.id).toBe(theirs.invoice);
    expect((await listCustomers(mine.owner)).map((row) => row.id)).toEqual([mine.customer]);
    expect((await listInvoices(mine.owner, { tab: 'all' })).rows.map((row) => row.id)).toEqual([
      mine.invoice,
    ]);
  });

  it('N-1: takes no update and no delete', async () => {
    await expect(
      updateCustomer(mine.owner, theirs.customer, { ...customerInput('THEIRS'), name: 'Taken' }, 1),
    ).rejects.toMatchObject(missing);
    await expect(
      updateInvoiceDraft(mine.owner, theirs.invoice, invoiceInput(mine.customer, mine.account), 1),
    ).rejects.toMatchObject(missing);
    await expect(deleteInvoiceDraft(mine.owner, theirs.invoice)).rejects.toMatchObject(missing);
    await expect(archiveVendor(mine.owner, theirs.vendor)).rejects.toMatchObject(missing);
    expect((await getCustomer(theirs.owner, theirs.customer)).name).toBe('Customer THEIRS');
    expect((await getVendor(theirs.owner, theirs.vendor)).name).toBe('Vendor THEIRS');
    expect(await invoiceCount(theirs)).toBe(1);
  });

  it('N-1: is refused in a link field, and nothing is written', async () => {
    await expect(
      createInvoiceDraft(mine.owner, 'invoice', invoiceInput(theirs.customer, mine.account)),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(NOT_FOUND|VALIDATION)$/) });
    await expect(
      createInvoiceDraft(mine.owner, 'invoice', invoiceInput(mine.customer, theirs.account)),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^(NOT_FOUND|VALIDATION)$/) });
    expect(await invoiceCount(mine)).toBe(1);
  });
});

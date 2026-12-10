/**
 * Polish round 3 on the real database with the guard on:
 *   - the estimates list and an estimate's own address are found, a made up estimate number is not;
 *   - an estimate keeps a discount and files, and Turn into invoice carries both over;
 *   - files ticked "Send with the email" are the ones the estimate email attaches;
 *   - a blank or $0.00 estimate cannot be sent or marked sent;
 *   - an accepted estimate can be changed to turned down;
 *   - mileage: miles times the shop's rate on the travel account, no receipt needed, the rate kept.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createCustomer } from '@/server/domain/customers';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { readInvoiceDocument } from '@/server/domain/invoice-document';
import {
  createEstimate,
  decideEstimate,
  sendEstimate,
  turnEstimateIntoInvoice,
} from '@/server/domain/estimates';
import { getEstimateDetail } from '@/server/domain/estimate-reads';
import {
  listEstimateFiles,
  listInvoiceFiles,
  setInvoiceFileSend,
  uploadEstimateFile,
} from '@/server/domain/attachments';
import { ledgerAccessFor } from '@/server/domain/access';
import { filesForEmail } from '@/server/domain/invoice-email';
import { createExpense, submitExpense, updateExpense } from '@/server/domain/expenses';
import { getExpenseDetail } from '@/server/domain/expense-reads';
import { saveApprovalSettings } from '@/server/domain/bill-settings';
import { routeMissing } from '@/features/routes/route-missing';
import { isDomainError } from '@/server/errors';
import { todayInZone } from '@/lib/dates';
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
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Round Three Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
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
    code: 'TRIO',
    name: 'Trio Round Three',
    billingEmails: ['ap@trio.example'],
  });
  return { org, owner, account, customer };
}

const line = (w: World, price: string, description = `Kitting ${price}`) => ({
  itemId: null,
  description,
  quantity: '1',
  unitPrice: price,
  accountId: w.account['4000']!,
  taxRateId: null,
  serviceDate: null,
});

const estimateInput = (
  w: World,
  lines: ReturnType<typeof line>[],
  discount: { kind: 'percent' | 'amount'; value: string } | null = null,
) => ({
  customerId: w.customer,
  issueDate: today,
  expiresOn: null,
  poNumber: null,
  memo: 'Spring kits',
  internalNote: null,
  lines,
  discount,
});

describe.skipIf(!ready)('round 3 estimates', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round3-estimates');
  });
  afterAll(async () => w?.org.destroy());

  it('finds the estimates list and a real estimate, and not a made up number', async () => {
    const rights = (await ledgerAccessFor(w.owner)).rights;
    const id = await createEstimate(w.owner, estimateInput(w, [line(w, '500.00')]));
    const { number } = await sendEstimate(w.owner, id, { email: false });
    expect(await routeMissing(w.owner, '/invoices/estimates', rights)).toBe(false);
    expect(await routeMissing(w.owner, '/invoices/estimates?tab=accepted', rights)).toBe(false);
    expect(await routeMissing(w.owner, '/invoices/estimates/new', rights)).toBe(false);
    expect(await routeMissing(w.owner, `/invoices/estimates/${number}`, rights)).toBe(false);
    expect(await routeMissing(w.owner, `/invoices/estimates/${id}`, rights)).toBe(false);
    expect(await routeMissing(w.owner, '/invoices/estimates/EST-99999', rights)).toBe(true);
  });

  it('keeps a discount and files, and carries both into the invoice', async () => {
    const id = await createEstimate(
      w.owner,
      estimateInput(w, [line(w, '1000.00'), line(w, '200.00')], { kind: 'percent', value: '10' }),
    );
    const draft = await getEstimateDetail(w.owner, id);
    expect(draft?.doc.totalCents).toBe('108000');
    expect(draft?.doc.discount).toMatchObject({ kind: 'percent' });
    expect(draft?.doc.lines).toHaveLength(2);

    const file = await uploadEstimateFile(w.owner, {
      estimateId: id,
      name: 'layout.pdf',
      contentType: 'application/pdf',
      bytes: PDF,
    });
    const kept = await uploadEstimateFile(w.owner, {
      estimateId: id,
      name: 'notes.pdf',
      contentType: 'application/pdf',
      bytes: PDF,
    });
    await setInvoiceFileSend(w.owner, kept.id, false);
    expect((await listEstimateFiles(w.owner, id)).map((row) => row.name).sort()).toEqual([
      'layout.pdf',
      'notes.pdf',
    ]);

    const sent = await sendEstimate(w.owner, id, { email: true, message: null });
    expect(sent.emailId).not.toBeNull();
    // What deliverEstimateEmail attaches beside the PDF.
    const names = (await filesForEmail(w.owner, id, 'estimate')).map((row) => row.name);
    expect(names).toContain('layout.pdf');
    expect(names).not.toContain('notes.pdf');
    expect(file.sendWithEmail).toBe(true);

    const invoiceId = await turnEstimateIntoInvoice(w.owner, id, today);
    const invoice = await readInvoiceDocument(w.owner, invoiceId);
    expect(invoice.totalCents).toBe('108000');
    expect(invoice.discount).toMatchObject({ kind: 'percent' });
    expect((await listInvoiceFiles(w.owner, invoiceId)).map((row) => row.name).sort()).toEqual([
      'layout.pdf',
      'notes.pdf',
    ]);
    expect(
      await failure(
        uploadEstimateFile(w.owner, {
          estimateId: id,
          name: 'late.pdf',
          contentType: 'application/pdf',
          bytes: PDF,
        }),
      ),
    ).toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses to send or mark sent a blank or $0.00 estimate', async () => {
    const zero = await createEstimate(w.owner, estimateInput(w, [line(w, '0.00', 'Free look')]));
    expect(await failure(sendEstimate(w.owner, zero, { email: false }))).toMatchObject({
      code: 'VALIDATION',
    });
    expect(await failure(sendEstimate(w.owner, zero, { email: true, message: null }))).toMatchObject({
      code: 'VALIDATION',
    });
    expect((await getEstimateDetail(w.owner, zero))?.doc.number).toBeNull();
  });

  it('changes an accepted estimate to turned down, and back', async () => {
    const id = await createEstimate(w.owner, estimateInput(w, [line(w, '300.00')]));
    await sendEstimate(w.owner, id, { email: false });
    await decideEstimate(w.owner, id, 'accepted', null);
    await decideEstimate(w.owner, id, 'declined', 'They went another way');
    expect(await getEstimateDetail(w.owner, id)).toMatchObject({ shown: 'declined' });
    await decideEstimate(w.owner, id, 'accepted', 'They came back');
    expect(await getEstimateDetail(w.owner, id)).toMatchObject({ shown: 'accepted' });
  });
});

describe.skipIf(!ready)('round 3 mileage', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('round3-mileage');
  });
  afterAll(async () => w?.org.destroy());

  const miles = (value: string, extra: { customerId?: string | null } = {}) => ({
    kind: 'reimbursement' as const,
    spentOn: today,
    merchant: null,
    paidFromAccountId: null,
    amountCents: B(0),
    memo: 'Client visit',
    lines: [{ accountId: '', amountCents: B(0), customerId: extra.customerId ?? null }],
    mileage: { miles: value, tripFrom: 'The warehouse', tripTo: 'Trio, downtown' },
  });

  it('pays miles times the rate on the travel account, and needs no receipt', async () => {
    const saved = await createExpense(w.owner, miles('42.5', { customerId: w.customer }));
    const detail = await getExpenseDetail(w.owner, saved.id);
    expect(detail?.amountCents).toBe('2975');
    expect(detail?.kind).toBe('reimbursement');
    expect(detail?.mileage).toEqual({
      miles: '42.5',
      rate: '0.7000',
      tripFrom: 'The warehouse',
      tripTo: 'Trio, downtown',
    });
    expect(detail?.lines).toHaveLength(1);
    expect(detail?.lines[0]).toMatchObject({
      accountId: w.account['6700'],
      amountCents: '2975',
      customerId: w.customer,
    });
    expect(detail?.receipt.needed).toBe(false);
    await submitExpense(w.owner, saved.id, w.owner.userId);
    expect((await getExpenseDetail(w.owner, saved.id))?.status).toBe('submitted');
  });

  it('uses the rate from Settings, keeps it on the expense, and refuses a bad distance', async () => {
    await saveApprovalSettings(w.owner, {
      separateApproval: true,
      autoApproveBelowCents: null,
      writeOffLimitCents: B(50_000),
      priceToleranceBp: 200,
      agencyHoursTolerance: '0.50',
      mileageRate: '0.655',
    });
    const saved = await createExpense(w.owner, miles('100'));
    const detail = await getExpenseDetail(w.owner, saved.id);
    expect(detail?.amountCents).toBe('6550');
    expect(detail?.mileage?.rate).toBe('0.6550');
    expect(await failure(updateExpense(w.owner, saved.id, miles('12.55'), detail!.version))).toMatchObject({
      code: 'VALIDATION',
    });
    expect(await failure(createExpense(w.owner, miles('0')))).toMatchObject({ code: 'VALIDATION' });
    expect(
      await failure(
        saveApprovalSettings(w.owner, {
          separateApproval: true,
          autoApproveBelowCents: null,
          writeOffLimitCents: B(50_000),
          priceToleranceBp: 200,
          agencyHoursTolerance: '0.50',
          mileageRate: '12',
        }),
      ),
    ).toMatchObject({ code: 'VALIDATION' });
  });
});

/**
 * Phase 4 on the real database (docs/ledger/SPEC.md 13, "4. Bills and payments"), as the plain role
 * with the guard on. Throwaway orgs; the org cascade removes them at the end.
 *
 * Proves the definition of done:
 *   - approve vs pay: with two approvers the person who entered a bill cannot approve it and the
 *     approver cannot pay it; with one approver the same person enters, approves and pays;
 *   - AP aging equals AP (the Bills to pay account) on every as of date after a random sequence of
 *     enter, approve, pay, pay run, vendor credit, void and void payment (a property test);
 *   - an approver never receives an invoice field: the approver's bill list and bill page are walked
 *     for any invoice or money owed to you key, and a bill outside their queue is not there;
 *   - the receipt match flags a bill line that bills 40 more units than a WMS purchase order line
 *     received, on a throwaway warehouse schema made with `CREATE TABLE ... (LIKE wms.<table>)`.
 * And the rest of 4.7: posting accounts, send back, auto approve, duplicates, schedule, vendor
 * credits, void and void payment, the pay run, attachment access.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor } from '@/server/domain/vendors';
import { createBill, recheckBill, updateBill, type BillInput } from '@/server/domain/bills';
import {
  applyVendorCredit,
  approveBill,
  removeVendorCreditApplication,
  requestApproval,
  scheduleBill,
  sendBackBill,
  voidBill,
} from '@/server/domain/bill-approval';
import { recordBillPayment, runPayRun, voidBillPayment } from '@/server/domain/bill-payments';
import { getBillDetail, listBills } from '@/server/domain/bill-reads';
import {
  apAgingInputs,
  apAgingReport,
  apBalanceAsOf,
  billsHome,
  billsWaitingCount,
  payRunData,
} from '@/server/domain/payables-reads';
import { listBillFiles, readAttachment, removeBillFile, uploadBillFile } from '@/server/domain/attachments';
import { getGeneralSettings, removeLogo, uploadLogo } from '@/server/domain/general-settings';
import {
  saveApprovalSettings,
  saveVendorBillSettings,
  setCanApproveBills,
} from '@/server/domain/bill-settings';
import { isDomainError } from '@/server/errors';
import { agePayables } from '@/lib/calc/ap-aging';
import { addDays, todayInZone } from '@/lib/dates';
import type { LedgerRole } from '@/lib/permissions';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const B = (n: number | string) => BigInt(n);
const today = todayInZone('UTC');

async function failure(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; fields?: Readonly<Record<string, string>> } | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (isDomainError(error)) return { code: error.code, message: error.message, fields: error.fields };
    throw error;
  }
}

interface World {
  org: TestOrg;
  owner: DomainContext;
  roles: Record<Exclude<LedgerRole, 'owner' | 'none'>, DomainContext>;
  account: Record<string, string>;
  vendor: (name: string, kinds?: ('supplier' | 'temp_agency' | 'service')[]) => Promise<string>;
}

async function makeWorld(
  label: string,
  roles: readonly Exclude<LedgerRole, 'owner' | 'none'>[] = [
    'admin',
    'bookkeeper',
    'approver',
    'viewer',
    'submitter',
  ],
): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Bills Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const made = {} as World['roles'];
  for (const role of roles) {
    const ctx = await org.member('member', `Bills ${role}`);
    await org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      ctx.userId,
      role,
    ]);
    made[role] = ctx;
  }
  const account: Record<string, string> = {};
  for (const row of await org.query<{ id: string; number: string }>(
    `select id, number from ledger.accounts where org_id = $1`,
    [org.orgId],
  ))
    account[row.number] = row.id;
  const vendor = (name: string, kinds: ('supplier' | 'temp_agency' | 'service')[] = ['supplier']) =>
    createVendor(owner, {
      name,
      kinds,
      email: null,
      phone: null,
      address: null,
      notes: null,
      termsId: null,
      defaultAccountId: account['5200']!,
      tracks1099: false,
      w9OnFile: false,
    });
  return { org, owner, roles: made, account, vendor };
}

const bill = (
  w: World,
  vendorId: string,
  cents: number,
  billDate: string,
  extra: Partial<BillInput> = {},
): BillInput => ({
  kind: 'bill',
  vendorId,
  vendorRef: null,
  billDate,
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
  ...extra,
});

async function entryLines(w: World, sourceType: string, sourceId: string) {
  return w.org.query<{ number: string; debit: string; credit: string; posting_seq: number }>(
    `select a.number, l.debit_cents::text as debit, l.credit_cents::text as credit, e.posting_seq from ledger.journal_lines l
       join ledger.journal_entries e on e.id = l.entry_id join ledger.accounts a on a.id = l.account_id
      where e.org_id = $1 and e.source_type = $2 and e.source_id = $3 order by e.posting_seq, l.line_no`,
    [w.org.orgId, sourceType, sourceId],
  );
}

describe.skipIf(!ready)('bills on the database', () => {
  let w: World;
  let supplier: string;

  beforeAll(async () => {
    w = await makeWorld('bills');
    supplier = await w.vendor('Ridgeway Test Packaging');
  });
  afterAll(async () => w?.org.destroy());

  it('enters a bill as a draft with its number, posts on approval, and pays from the bank', async () => {
    const saved = await createBill(
      w.roles.bookkeeper,
      bill(w, supplier, 250000, addDays(today, -10), { vendorRef: 'RP-1' }),
      { submit: { approverId: w.roles.approver.userId } },
    );
    expect(saved).toMatchObject({ number: 'BILL-1001', status: 'draft', autoApproved: false });
    expect(await entryLines(w, 'bill', saved.id)).toEqual([]);
    expect(await billsWaitingCount(w.roles.approver, true)).toBe(1);
    await approveBill(w.roles.approver, saved.id);
    expect(await entryLines(w, 'bill', saved.id)).toEqual([
      { number: '5200', debit: '250000', credit: '0', posting_seq: 0 },
      { number: '2000', debit: '0', credit: '250000', posting_seq: 0 },
    ]);
    const paid = await recordBillPayment(w.roles.bookkeeper, {
      vendorId: supplier,
      paidOn: addDays(today, -2),
      accountId: w.account['1000']!,
      method: 'check',
      reference: '1001',
      memo: null,
      applications: [{ billId: saved.id, amountCents: B(100000) }],
    });
    expect(paid.number).toBe('BP-1001');
    expect(await entryLines(w, 'bill_payment', paid.id)).toEqual([
      { number: '2000', debit: '100000', credit: '0', posting_seq: 0 },
      { number: '1000', debit: '0', credit: '100000', posting_seq: 0 },
    ]);
    const [row] = await w.org.query<{ status: string; paid: string; balance: string }>(
      `select status, paid_cents::text as paid, balance_cents::text as balance from ledger.bills where id = $1`,
      [saved.id],
    );
    expect(row).toEqual({ status: 'approved', paid: '100000', balance: '150000' });
  });

  it('refuses a second bill with the same vendor reference, and asks about a look alike', async () => {
    const same = await failure(
      createBill(w.roles.bookkeeper, bill(w, supplier, 1000, today, { vendorRef: 'rp-1' })),
    );
    expect(same?.code).toBe('CONFLICT');
    expect(same?.message).toContain('already has a bill numbered rp-1');
    await createBill(w.roles.bookkeeper, bill(w, supplier, 4321, '2026-11-03'));
    const alike = await failure(createBill(w.roles.bookkeeper, bill(w, supplier, 4321, '2026-11-03')));
    expect(alike?.code).toBe('CONFLICT');
    expect(alike?.message).toMatch(/^This looks like BILL-\d+ from Nov 3, 2026\. Add it anyway\?$/);
    expect(alike?.fields?.duplicate).toMatch(/^BILL-/);
    const anyway = await createBill(w.roles.bookkeeper, bill(w, supplier, 4321, '2026-11-03'), {
      allowDuplicate: true,
    });
    expect(anyway.status).toBe('draft');
  });

  it('sends a bill back with a note, and it can be fixed and sent again', async () => {
    const saved = await createBill(w.roles.bookkeeper, bill(w, supplier, 7700, today), {
      submit: { approverId: w.roles.approver.userId },
    });
    await sendBackBill(w.roles.approver, saved.id, 'The quantity is 70, not 77.');
    const [row] = await w.org.query<{ requested: string | null; note: string }>(
      `select approval_requested_at as requested, sent_back_note as note from ledger.bills where id = $1`,
      [saved.id],
    );
    expect(row).toEqual({ requested: null, note: 'The quantity is 70, not 77.' });
    const notes = await w.org.query<{ kind: string }>(
      `select kind from core.notification_items where app = 'ledger' and org_id = $1 and user_id = $2`,
      [w.org.orgId, w.roles.bookkeeper.userId],
    );
    expect(notes.map((note) => note.kind)).toContain('bill.sent_back');
    const detail = await getBillDetail(w.roles.bookkeeper, saved.number);
    await updateBill(w.roles.bookkeeper, saved.id, bill(w, supplier, 7000, today), detail!.version, {
      submit: { approverId: w.roles.approver.userId },
    });
    const [after] = await w.org.query<{ total: string; note: string | null; requested: string | null }>(
      `select total_cents::text as total, sent_back_note as note, approval_requested_at::text as requested from ledger.bills where id = $1`,
      [saved.id],
    );
    expect(after!.total).toBe('7000');
    expect(after!.note).toBeNull();
    expect(after!.requested).not.toBeNull();
  });

  it('approves a small bill from a trusted vendor on entry (auto approve)', async () => {
    const waste = await w.vendor('Clearline Test Waste', ['service']);
    await saveApprovalSettings(w.owner, {
      separateApproval: true,
      autoApproveBelowCents: B(50000),
      writeOffLimitCents: B(50000),
      priceToleranceBp: 200,
      agencyHoursTolerance: '0.50',
    });
    await saveVendorBillSettings(w.owner, waste, {
      defaultApproverId: w.roles.approver.userId,
      autoApprove: true,
    });
    const small = await createBill(w.roles.bookkeeper, bill(w, waste, 18500, today));
    expect(small).toMatchObject({ status: 'approved', autoApproved: true });
    const big = await createBill(w.roles.bookkeeper, bill(w, waste, 50000, today), {
      submit: { approverId: null },
    });
    expect(big).toMatchObject({ status: 'draft', autoApproved: false });
    const [row] = await w.org.query<{ approver: string }>(
      `select approver_id as approver from ledger.bills where id = $1`,
      [big.id],
    );
    expect(row!.approver).toBe(w.roles.approver.userId);
    // Only an owner or admin trusts a vendor.
    expect(
      (
        await failure(
          saveVendorBillSettings(w.roles.bookkeeper, supplier, {
            defaultApproverId: null,
            autoApprove: true,
          }),
        )
      )?.code,
    ).toBe('FORBIDDEN');
  });

  it('schedules, unschedules, voids with nothing paid, and refuses a void with a payment', async () => {
    const saved = await createBill(w.roles.bookkeeper, bill(w, supplier, 9900, addDays(today, -1)), {
      submit: { approverId: w.roles.approver.userId },
    });
    await approveBill(w.roles.approver, saved.id);
    await scheduleBill(w.roles.bookkeeper, saved.id, addDays(today, 5));
    expect(
      (await w.org.query<{ status: string }>(`select status from ledger.bills where id = $1`, [saved.id]))[0]!
        .status,
    ).toBe('scheduled');
    await scheduleBill(w.roles.bookkeeper, saved.id, null);
    expect(
      (await w.org.query<{ status: string }>(`select status from ledger.bills where id = $1`, [saved.id]))[0]!
        .status,
    ).toBe('approved');
    await voidBill(w.roles.bookkeeper, saved.id, 'Entered twice');
    const lines = await entryLines(w, 'bill', saved.id);
    expect(lines.map((line) => [line.number, line.debit, line.credit, line.posting_seq])).toEqual([
      ['5200', '9900', '0', 0],
      ['2000', '0', '9900', 0],
      ['5200', '0', '9900', 1],
      ['2000', '9900', '0', 1],
    ]);
    const [first] = await w.org.query<{ id: string }>(
      `select id from ledger.bills where org_id = $1 and number = 'BILL-1001'`,
      [w.org.orgId],
    );
    expect((await failure(voidBill(w.roles.bookkeeper, first!.id, 'no')))?.message).toContain(
      'paid or applied',
    );
  });

  it('applies a vendor credit to a bill and takes it off again', async () => {
    const saved = await createBill(w.roles.bookkeeper, bill(w, supplier, 30000, addDays(today, -5)), {
      submit: { approverId: w.roles.approver.userId },
    });
    await approveBill(w.roles.approver, saved.id);
    const credit = await createBill(
      w.roles.bookkeeper,
      { ...bill(w, supplier, 9800, addDays(today, -4)), kind: 'vendor_credit' },
      { submit: { approverId: w.roles.approver.userId } },
    );
    expect(credit.number).toBe('VC-1001');
    await approveBill(w.roles.approver, credit.id);
    expect(await entryLines(w, 'vendor_credit', credit.id)).toEqual([
      { number: '2000', debit: '9800', credit: '0', posting_seq: 0 },
      { number: '5200', debit: '0', credit: '9800', posting_seq: 0 },
    ]);
    expect(
      (await failure(applyVendorCredit(w.roles.bookkeeper, credit.id, saved.id, B(9801))))?.message,
    ).toContain('is left');
    await applyVendorCredit(w.roles.bookkeeper, credit.id, saved.id, B(6000));
    const rows = await w.org.query<{
      id: string;
      paid: string;
      credited: string;
      balance: string;
      status: string;
    }>(
      `select id, paid_cents::text as paid, credited_cents::text as credited, balance_cents::text as balance, status from ledger.bills where id = any($1::uuid[]) order by kind`,
      [[saved.id, credit.id]],
    );
    expect(rows.find((row) => row.id === saved.id)).toMatchObject({
      credited: '6000',
      balance: '24000',
      status: 'approved',
    });
    expect(rows.find((row) => row.id === credit.id)).toMatchObject({
      paid: '6000',
      balance: '3800',
      status: 'approved',
    });
    const [app] = await w.org.query<{ id: string }>(
      `select id from ledger.bill_payment_applications where vendor_credit_id = $1`,
      [credit.id],
    );
    await removeVendorCreditApplication(w.roles.bookkeeper, app!.id);
    const [back] = await w.org.query<{ balance: string }>(
      `select balance_cents::text as balance from ledger.bills where id = $1`,
      [saved.id],
    );
    expect(back!.balance).toBe('30000');
  });

  it('a pay run makes one payment per vendor, and voiding a payment makes the bills owed again', async () => {
    const other = await w.vendor('Bluewater Test Freight');
    const a = await createBill(w.roles.bookkeeper, bill(w, supplier, 11100, addDays(today, -6)), {
      submit: { approverId: w.roles.approver.userId },
    });
    const b = await createBill(
      w.roles.bookkeeper,
      bill(w, supplier, 22200, addDays(today, -6), { vendorRef: 'RP-2' }),
      { submit: { approverId: w.roles.approver.userId } },
    );
    const c = await createBill(w.roles.bookkeeper, bill(w, other, 33300, addDays(today, -6)), {
      submit: { approverId: w.roles.approver.userId },
    });
    for (const saved of [a, b, c]) await approveBill(w.roles.approver, saved.id);
    const data = await payRunData(w.roles.bookkeeper);
    expect(data.bills.map((row) => row.id)).toEqual(expect.arrayContaining([a.id, b.id, c.id]));
    const run = await runPayRun(w.roles.bookkeeper, {
      paidOn: today,
      accountId: w.account['1000']!,
      method: 'check',
      memo: null,
      references: { [supplier]: '2001' },
      items: [a, b, c].map((saved) => ({
        billId: saved.id,
        amountCents: saved.id === c.id ? B(33300) : saved.id === a.id ? B(11100) : B(22200),
      })),
    });
    expect(run.payments).toHaveLength(2);
    expect(run.totalCents).toBe('66600');
    const supplierPayment = run.payments.find((payment) => payment.vendorId === supplier)!;
    expect(supplierPayment.amountCents).toBe('33300');
    expect(
      (await w.org.query<{ status: string }>(`select status from ledger.bills where id = $1`, [a.id]))[0]!
        .status,
    ).toBe('paid');
    await voidBillPayment(w.roles.bookkeeper, supplierPayment.id, 'Check was never mailed');
    const statuses = await w.org.query<{ id: string; status: string; balance: string }>(
      `select id, status, balance_cents::text as balance from ledger.bills where id = any($1::uuid[])`,
      [[a.id, b.id]],
    );
    expect(statuses.every((row) => row.status === 'approved' && row.balance !== '0')).toBe(true);
    const net = await w.org.query<{ net: string }>(
      `select coalesce(sum(l.debit_cents - l.credit_cents), 0)::text as net from ledger.journal_lines l join ledger.journal_entries e on e.id = l.entry_id where e.source_type = 'bill_payment' and e.source_id = $1`,
      [supplierPayment.id],
    );
    expect(net[0]!.net).toBe('0');
    expect(
      (await failure(voidBillPayment(w.roles.bookkeeper, supplierPayment.id, 'again')))?.message,
    ).toContain('already void');
  });

  it('keeps a file that waits for its bill with its sender, attaches it on save, counts it, and removes it from a draft only', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n% waiting bill\n');
    const waiting = await uploadBillFile(w.roles.bookkeeper, {
      billId: null,
      name: 'wait/ing.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });
    expect(waiting.name).toBe('wait_ing.pdf');
    // Only the person who sent it reads it while it waits.
    expect(Buffer.from((await readAttachment(w.roles.bookkeeper, waiting.id)).bytes)).toEqual(
      Buffer.from(pdf),
    );
    expect((await failure(readAttachment(w.roles.admin, waiting.id)))?.code).toBe('NOT_FOUND');
    expect((await failure(removeBillFile(w.roles.admin, waiting.id)))?.code).toBe('NOT_FOUND');
    // Somebody else's save does not take it.
    const theirs = await createBill(
      w.roles.admin,
      bill(w, supplier, 6100, today, { attachmentIds: [waiting.id] }),
    );
    expect(await listBillFiles(w.roles.admin, theirs.id)).toEqual([]);
    const mine = await createBill(
      w.roles.bookkeeper,
      bill(w, supplier, 6200, today, { attachmentIds: [waiting.id] }),
    );
    expect((await listBillFiles(w.roles.bookkeeper, mine.id)).map((file) => file.id)).toEqual([waiting.id]);
    expect((await readAttachment(w.roles.admin, waiting.id)).contentType).toBe('application/pdf');
    const second = await uploadBillFile(w.roles.bookkeeper, {
      billId: mine.id,
      name: 'second.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });
    // Newest first on the bill, and the list shows how many.
    expect((await listBillFiles(w.roles.bookkeeper, mine.id)).map((file) => file.name)).toEqual([
      'second.pdf',
      'wait_ing.pdf',
    ]);
    const listed = await listBills(w.roles.bookkeeper, { tab: 'all' });
    expect(listed.rows.find((row) => row.id === mine.id)?.files).toBe(2);
    expect(listed.rows.find((row) => row.id === theirs.id)?.files).toBe(0);
    await removeBillFile(w.roles.bookkeeper, second.id);
    expect((await failure(readAttachment(w.roles.bookkeeper, second.id)))?.code).toBe('NOT_FOUND');
    expect(
      (await listBills(w.roles.bookkeeper, { tab: 'all' })).rows.find((row) => row.id === mine.id)?.files,
    ).toBe(1);
    // Once the bill is approved its files stay.
    await requestApproval(w.roles.bookkeeper, mine.id, w.roles.approver.userId);
    await approveBill(w.roles.approver, mine.id);
    expect((await failure(removeBillFile(w.roles.bookkeeper, waiting.id)))?.code).toBe('CONFLICT');
  });

  it('keeps one invoice logo: a PNG or JPG, replaced and removed for good', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
    const first = await uploadLogo(w.roles.admin, { name: 'logo.png', contentType: 'image/png', bytes: png });
    const firstId = first.url.split('/').at(-1)!;
    expect((await getGeneralSettings(w.roles.admin)).logoUrl).toBe(first.url);
    // Anyone who reads money reads the logo.
    expect((await readAttachment(w.roles.viewer, firstId)).contentType).toBe('image/png');
    expect((await failure(readAttachment(w.roles.submitter, firstId)))?.code).toBe('NOT_FOUND');
    expect(
      (
        await failure(
          uploadLogo(w.roles.admin, {
            name: 'logo.pdf',
            contentType: 'application/pdf',
            bytes: new TextEncoder().encode('%PDF-1.4\n'),
          }),
        )
      )?.code,
    ).toBe('VALIDATION');
    const second = await uploadLogo(w.roles.admin, { name: 'new.png', contentType: 'image/png', bytes: png });
    expect(second.url).not.toBe(first.url);
    expect((await failure(readAttachment(w.roles.admin, firstId)))?.code).toBe('NOT_FOUND');
    await removeLogo(w.roles.admin);
    expect((await getGeneralSettings(w.roles.admin)).logoUrl).toBeNull();
    expect((await failure(readAttachment(w.roles.admin, second.url.split('/').at(-1)!)))?.code).toBe(
      'NOT_FOUND',
    );
  });

  it('keeps the files of a bill behind access: the approver sees them only for bills in their queue', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n% test bill\n');
    const mine = await createBill(w.roles.bookkeeper, bill(w, supplier, 5100, today), {
      submit: { approverId: w.roles.approver.userId },
    });
    const file = await uploadBillFile(w.roles.bookkeeper, {
      billId: mine.id,
      name: 'bill.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });
    expect((await readAttachment(w.roles.approver, file.id)).name).toBe('bill.pdf');
    const elsewhere = await createBill(w.roles.bookkeeper, bill(w, supplier, 5200, today), {
      submit: { approverId: w.roles.admin.userId },
    });
    const hidden = await uploadBillFile(w.roles.bookkeeper, {
      billId: elsewhere.id,
      name: 'other.pdf',
      contentType: 'application/pdf',
      bytes: pdf,
    });
    expect((await failure(readAttachment(w.roles.approver, hidden.id)))?.code).toBe('NOT_FOUND');
    expect((await failure(readAttachment(w.roles.submitter, file.id)))?.code).toBe('NOT_FOUND');
    expect(
      (
        await failure(
          uploadBillFile(w.roles.bookkeeper, {
            billId: mine.id,
            name: 'x.exe',
            contentType: 'application/pdf',
            bytes: new TextEncoder().encode('MZ...'),
          }),
        )
      )?.code,
    ).toBe('VALIDATION');
  });

  it('an approver never receives an invoice field, and sees only the bills sent to them', async () => {
    const list = await listBills(w.roles.approver, { tab: 'all' });
    expect(list.seesAll).toBe(false);
    const ids = new Set(list.rows.map((row) => row.id));
    const all = await w.org.query<{ id: string; approver_id: string | null }>(
      `select id, approver_id from ledger.bills where org_id = $1 and deleted_at is null`,
      [w.org.orgId],
    );
    for (const row of all) expect(ids.has(row.id)).toBe(row.approver_id === w.roles.approver.userId);
    const detail = await getBillDetail(w.roles.approver, list.rows[0]!.number!);
    expect(detail!.payments).toEqual([]);
    const banned = /invoice|customerBalance|owedToYou|receivable|creditNote|arAging|moneyHidden/i;
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${path}[${index}]`));
      if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          expect(banned.test(key), `${path}.${key} is an invoice field`).toBe(false);
          walk(inner, `${path}.${key}`);
        }
      }
    };
    walk(list, 'list');
    walk(detail, 'detail');
    const notMine = all.find((row) => row.approver_id !== w.roles.approver.userId)!;
    expect(await getBillDetail(w.roles.approver, notMine.id)).toBeNull();
    expect((await failure(billsHome(w.roles.approver)))?.code).toBe('FORBIDDEN');
    expect((await failure(apAgingReport(w.roles.approver)))?.code).toBe('FORBIDDEN');
    expect((await failure(listBills(w.roles.submitter, { tab: 'all' })))?.code).toBe('FORBIDDEN');
  });
});

describe.skipIf(!ready)('approve vs pay (SPEC 3.3)', () => {
  it('with two approvers: the enterer cannot approve, the approver cannot pay, another person can', async () => {
    const w = await makeWorld('bills-two', ['admin', 'approver']);
    try {
      const vendor = await w.vendor('Two Approver Supplies');
      // The admin enters; the admin may not approve their own bill while two people can approve.
      const saved = await createBill(w.roles.admin, bill(w, vendor, 12345, addDays(today, -3)), {
        submit: { approverId: w.roles.approver.userId },
      });
      const own = await failure(approveBill(w.roles.admin, saved.id));
      expect(own?.code).toBe('FORBIDDEN');
      expect(own?.message).toContain('You entered this bill');
      await approveBill(w.roles.approver, saved.id);
      // The approver approved it, so the approver may not record its payment ...
      const access = await w.org.query<{ role: string }>(
        `select role from ledger.member_roles where user_id = $1`,
        [w.roles.approver.userId],
      );
      expect(access[0]!.role).toBe('approver');
      // ... an approver has no bill:pay at all; a bookkeeper with the switch shows the pay rule itself.
      const bookkeeper = await w.org.member('member', 'Switch Bookkeeper');
      await w.org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
        w.org.orgId,
        bookkeeper.userId,
        'bookkeeper',
      ]);
      await setCanApproveBills(w.owner, bookkeeper.userId, true);
      const second = await createBill(w.roles.admin, bill(w, vendor, 2222, addDays(today, -3)), {
        submit: { approverId: bookkeeper.userId },
      });
      await approveBill(bookkeeper, second.id);
      const pay = await failure(
        recordBillPayment(bookkeeper, {
          vendorId: vendor,
          paidOn: today,
          accountId: w.account['1000']!,
          method: 'check',
          reference: null,
          memo: null,
          applications: [{ billId: second.id, amountCents: B(2222) }],
        }),
      );
      expect(pay?.code).toBe('FORBIDDEN');
      expect(pay?.message).toContain('You approved this bill');
      // Someone who did not approve it pays it.
      await recordBillPayment(w.roles.admin, {
        vendorId: vendor,
        paidOn: today,
        accountId: w.account['1000']!,
        method: 'check',
        reference: null,
        memo: null,
        applications: [{ billId: second.id, amountCents: B(2222) }],
      });
      expect(
        (
          await w.org.query<{ status: string }>(`select status from ledger.bills where id = $1`, [second.id])
        )[0]!.status,
      ).toBe('paid');
      const detail = await getBillDetail(w.roles.admin, saved.number);
      expect(detail!.approval.ruleWords).toContain('people can approve bills');
    } finally {
      await w.org.destroy();
    }
  });

  it('with one approver: the same person enters, approves and pays, and the screen says so', async () => {
    const org = await createTestOrg('bills-one');
    try {
      const owner = await org.member('owner', 'Solo Owner');
      await ensureLedgerSetup(org.orgId);
      await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
      const [acct] = await org.query<{ id: string }>(
        `select id from ledger.accounts where org_id = $1 and number = '5200'`,
        [org.orgId],
      );
      const [bank] = await org.query<{ id: string }>(
        `select id from ledger.accounts where org_id = $1 and number = '1000'`,
        [org.orgId],
      );
      const vendor = await createVendor(owner, {
        name: 'Solo Supplies',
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
      const saved = await createBill(owner, {
        kind: 'bill',
        vendorId: vendor,
        vendorRef: null,
        billDate: addDays(today, -2),
        dueDate: null,
        termsId: null,
        memo: null,
        lines: [
          {
            description: 'Tape',
            accountId: acct!.id,
            quantity: '10',
            unitPrice: '4.5000',
            amountCents: null,
          },
        ],
      });
      await requestApproval(owner, saved.id, owner.userId);
      const detail = await getBillDetail(owner, saved.number);
      expect(detail!.approval.cannotApprove).toBeNull();
      expect(detail!.approval.ruleWords).toBe(
        'You are the only approver. Ledger lets you approve your own bills.',
      );
      await approveBill(owner, saved.id);
      await recordBillPayment(owner, {
        vendorId: vendor,
        paidOn: today,
        accountId: bank!.id,
        method: 'cash',
        reference: null,
        memo: null,
        applications: [{ billId: saved.id, amountCents: B(4500) }],
      });
      expect(
        (await org.query<{ status: string }>(`select status from ledger.bills where id = $1`, [saved.id]))[0]!
          .status,
      ).toBe('paid');
    } finally {
      await org.destroy();
    }
  });
});

describe.skipIf(!ready)('AP aging equals AP (property)', () => {
  it('after a random sequence of bill events, the buckets less vendor credits equal Bills to pay on every date', async () => {
    const w = await makeWorld('bills-prop', ['admin', 'bookkeeper', 'approver']);
    try {
      const vendors = [
        await w.vendor('Prop Alpha'),
        await w.vendor('Prop Beta'),
        await w.vendor('Prop Gamma'),
      ];
      let seed = 4242;
      const rand = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
      const dates: string[] = [];
      for (let step = 0; step < 40; step += 1) {
        const date = addDays(today, -60 + step);
        dates.push(date);
        const action = rand();
        const vendor = pick(vendors);
        const open = await w.org.query<{
          id: string;
          vendor_id: string;
          balance: string;
          kind: string;
          bill_date: string;
          status: string;
        }>(
          `select id, vendor_id, balance_cents::text as balance, kind, bill_date::text, status from ledger.bills where org_id = $1 and deleted_at is null and status in ('approved', 'scheduled') and balance_cents > 0`,
          [w.org.orgId],
        );
        const payable = open.filter((row) => row.kind === 'bill' && row.bill_date <= date);
        if (action < 0.45 || payable.length === 0) {
          const kind = rand() < 0.15 ? 'vendor_credit' : 'bill';
          const saved = await createBill(
            w.roles.bookkeeper,
            {
              ...bill(w, vendor, 1000 + Math.floor(rand() * 90000), date),
              kind,
              dueDate: addDays(date, Math.floor(rand() * 40)),
            },
            { allowDuplicate: true, submit: { approverId: w.roles.approver.userId } },
          );
          if (rand() < 0.85) await approveBill(w.roles.approver, saved.id);
        } else if (action < 0.75) {
          const target = pick(payable);
          const amount =
            B(target.balance) > B(500) && rand() < 0.4 ? B(target.balance) / B(2) : B(target.balance);
          await recordBillPayment(w.roles.bookkeeper, {
            vendorId: target.vendor_id,
            paidOn: date,
            accountId: w.account['1000']!,
            method: 'check',
            reference: null,
            memo: null,
            applications: [{ billId: target.id, amountCents: amount }],
          });
        } else if (action < 0.85) {
          const credits = open.filter((row) => row.kind === 'vendor_credit' && row.bill_date <= date);
          const credit = credits[0];
          const target = credit ? payable.find((row) => row.vendor_id === credit.vendor_id) : undefined;
          if (credit && target) {
            const amount = B(credit.balance) < B(target.balance) ? B(credit.balance) : B(target.balance);
            await applyVendorCredit(w.roles.bookkeeper, credit.id, target.id, amount);
          }
        } else if (action < 0.93) {
          const [payment] = await w.org.query<{ id: string }>(
            `select id from ledger.bill_payments where org_id = $1 and voided_at is null order by random() limit 1`,
            [w.org.orgId],
          );
          if (payment) await voidBillPayment(w.roles.bookkeeper, payment.id, 'Property test');
        } else {
          const untouched = open.find((row) => row.kind === 'bill' && row.balance !== '0');
          if (untouched)
            await voidBill(w.roles.bookkeeper, untouched.id, 'Property test').catch(() => undefined);
        }
      }
      for (const date of [...dates, today]) {
        const { bills, credits } = await apAgingInputs(w.owner, date);
        const aged = agePayables(bills, credits, date);
        expect(aged.totalCents, `AP aging on ${date}`).toBe(await apBalanceAsOf(w.owner, date));
      }
      const report = await apAgingReport(w.owner);
      expect(report.totalCents).toBe(report.booksCents);
      // Stored balances equal their applications (SPEC 14 property 3).
      const drift = await w.org.query<{ n: number }>(
        `select count(*)::int as n from ledger.bills b where b.org_id = $1 and b.status not in ('draft', 'void') and b.balance_cents <> b.total_cents
           - coalesce((select sum(a.amount_cents) from ledger.bill_payment_applications a where a.removed_at is null and ((b.kind = 'bill' and a.bill_id = b.id) or (b.kind = 'vendor_credit' and a.vendor_credit_id = b.id))), 0)`,
        [w.org.orgId],
      );
      expect(drift[0]!.n).toBe(0);
    } finally {
      await w.org.destroy();
    }
  });
});

describe.skipIf(!ready)('receipt match against a WMS purchase order (4.7.2)', () => {
  it('flags the line that bills 40 more units than were received', async () => {
    const w = await makeWorld('bills-wms', ['bookkeeper', 'approver']);
    const schema = `wms_${w.org.orgId.replace(/-/g, '')}`;
    try {
      await w.org.query(`create schema "${schema}"`);
      for (const table of ['purchase_orders', 'purchase_order_lines', 'receipts', 'products']) {
        await w.org.query(`create table "${schema}"."${table}" (like wms."${table}" including defaults)`);
      }
      await w.org.query(
        `insert into core.wms_tenants (org_id, schema_name, status) values ($1, $2, 'active')`,
        [w.org.orgId, schema],
      );
      const po = '11111111-2222-4333-8444-555555555555';
      const line = '66666666-7777-4888-9999-aaaaaaaaaaaa';
      const product = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
      const [columns] = await w.org.query<{ cols: string }>(
        `select string_agg(column_name || ':' || is_nullable || ':' || coalesce(column_default, ''), ',') as cols from information_schema.columns where table_schema = 'wms' and table_name = 'purchase_orders'`,
      );
      expect(columns!.cols).toContain('code');
      await w.org
        .query(
          `insert into "${schema}".products (id, sku, name) select $1, 'FLTR-100', 'Paper filters' where exists (select 1)`,
          [product],
        )
        .catch(async () => {
          // The products table has more required columns in some warehouses: copy one shape row.
          await w.org.query(`insert into "${schema}".products select * from wms.products limit 1`);
          await w.org.query(
            `update "${schema}".products set id = $1, sku = 'FLTR-100', name = 'Paper filters'`,
            [product],
          );
        });
      await w.org.query(`insert into "${schema}".purchase_orders select * from wms.purchase_orders limit 1`);
      await w.org.query(
        `update "${schema}".purchase_orders set id = $1, code = 'PO-TEST-1', cancelled_at = null`,
        [po],
      );
      await w.org.query(
        `insert into "${schema}".purchase_order_lines select * from wms.purchase_order_lines limit 1`,
      );
      await w.org.query(
        `update "${schema}".purchase_order_lines set id = $1, purchase_order_id = $2, product_id = $3, ordered_quantity = 264, received_quantity = 264, unit_cost = 3.78`,
        [line, po, product],
      );
      await w.org.query(
        `insert into "${schema}".receipts select * from wms.receipts where purchase_order_line_id is not null limit 1`,
      );
      await w.org.query(
        `update "${schema}".receipts set id = 'r-test-1', purchase_order_id = $1, purchase_order_line_id = $2, quantity = 264, cancelled_at = null`,
        [po, line],
      );

      const vendor = await w.vendor('WMS Test Packaging');
      const saved = await createBill(
        w.roles.bookkeeper,
        {
          ...bill(w, vendor, 0, today),
          lines: [
            {
              description: 'Paper filters',
              accountId: w.account['5200']!,
              quantity: '304',
              unitPrice: '3.78',
              amountCents: null,
              wmsPoLineId: line,
              wmsPoCode: 'PO-TEST-1',
            },
          ],
        },
        { submit: { approverId: w.roles.approver.userId } },
      );
      const detail = await getBillDetail(w.roles.approver, saved.number);
      expect(detail!.wmsConnected).toBe(true);
      expect(detail!.receipt?.flagged).toBe(true);
      expect(detail!.lines[0]!.receipt).toEqual({
        flagged: true,
        words: 'Bills 304 but the warehouse received 264 on PO-TEST-1, 40 more than arrived.',
      });
      // The warehouse receives the rest: checking again clears the flag.
      await w.org.query(`update "${schema}".receipts set quantity = 304`);
      await recheckBill(w.roles.bookkeeper, saved.id);
      expect((await getBillDetail(w.roles.approver, saved.number))!.receipt?.flagged).toBe(false);
      // The check leaves a record, like every use of a sensitive right (F-262).
      expect(
        await w.org.query(
          `select actor_id, after #>> '{receipt,flagged}' as flagged from ledger.activity where org_id = $1 and entity_id = $2 and verb = 'bill.rechecked'`,
          [w.org.orgId, saved.id],
        ),
      ).toEqual([{ actor_id: w.roles.bookkeeper.userId, flagged: 'false' }]);
    } finally {
      await w.org
        .query(`delete from core.wms_tenants where org_id = $1`, [w.org.orgId])
        .catch(() => undefined);
      await w.org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
      await w.org.destroy();
    }
  });
});

/** CR-4 (F-127): a view only WMS keeps the purchase order matches a bill has; a new or changed match needs full access. */
describe.skipIf(!ready)('purchase order matches with WMS view only (CR-4, F-127)', () => {
  let w: World;
  let vendor: string;
  const PO_LINE = ['6a6a6a6a-7777-4888-9999-aaaaaaaaaaa1', '6a6a6a6a-7777-4888-9999-aaaaaaaaaaa2'];

  /** WMS's entitlement row: none is locked, a trial that ended yesterday is view only, an active plan is full. */
  const setWms = async (level: 'locked' | 'view_only' | 'full') => {
    await w.org.query(`delete from core.entitlements where org_id = $1 and module = 'wms'`, [w.org.orgId]);
    if (level !== 'locked')
      await w.org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'wms', $2, $3, case when $2 = 'trialing' then now() - interval '1 day' end)`,
        [
          w.org.orgId,
          level === 'view_only' ? 'trialing' : 'active',
          level === 'view_only' ? 'trial' : 'manual',
        ],
      );
    const { clearEntitlementsCache } = await import('@kitstak/entitlements');
    clearEntitlementsCache();
  };
  const matched = (poLineId: string | null, cents = 5000) =>
    bill(w, vendor, cents, today, {
      lines: [
        {
          description: 'Paper filters',
          accountId: w.account['5200']!,
          quantity: null,
          unitPrice: null,
          amountCents: B(cents),
          wmsPoLineId: poLineId,
          wmsPoCode: poLineId ? 'PO-TEST-1' : null,
        },
      ],
    });
  const versionOf = async (id: string) =>
    Number(
      (await w.org.query<{ version: number }>('select version from ledger.bills where id = $1', [id]))[0]!
        .version,
    );
  const matchesOf = async (id: string) =>
    (
      await w.org.query<{ id: string | null }>(
        'select wms_po_line_id::text as id from ledger.bill_lines where bill_id = $1',
        [id],
      )
    ).map((row) => row.id);

  let schema = '';

  beforeAll(async () => {
    w = await makeWorld('bills-wms-view-only', ['bookkeeper']);
    vendor = await w.vendor('View Only Packaging');
    // The org's own warehouse holds both lines: a line must be in it to be matched at all (F-128).
    schema = `wms_${w.org.orgId.replace(/-/g, '')}`;
    await w.org.query(`create schema "${schema}"`);
    for (const table of ['purchase_orders', 'purchase_order_lines', 'receipts', 'products'])
      await w.org.query(`create table "${schema}"."${table}" (like wms."${table}" including defaults)`);
    await w.org.query(
      `insert into core.wms_tenants (org_id, schema_name, status) values ($1, $2, 'active')`,
      [w.org.orgId, schema],
    );
    const po = '6b6b6b6b-7777-4888-9999-aaaaaaaaaaa0';
    await w.org.query(`insert into "${schema}".purchase_orders select * from wms.purchase_orders limit 1`);
    await w.org.query(
      `update "${schema}".purchase_orders set id = $1, code = 'PO-TEST-1', cancelled_at = null`,
      [po],
    );
    for (const id of PO_LINE) {
      await w.org.query(
        `insert into "${schema}".purchase_order_lines select * from wms.purchase_order_lines limit 1`,
      );
      await w.org.query(
        `update "${schema}".purchase_order_lines set id = $1, purchase_order_id = $2 where id not in (select unnest($3::text[]))`,
        [id, po, PO_LINE],
      );
    }
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 120_000);
  afterAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    const { clearEntitlementsCache } = await import('@kitstak/entitlements');
    clearEntitlementsCache();
    await w?.org
      .query(`delete from core.wms_tenants where org_id = $1`, [w.org.orgId])
      .catch(() => undefined);
    if (schema) await w?.org.query(`drop schema if exists "${schema}" cascade`).catch(() => undefined);
    await w?.org.destroy();
  });

  it('keeps the match a bill already has, and refuses a new or changed match', async () => {
    await setWms('full');
    const saved = await createBill(w.roles.bookkeeper, matched(PO_LINE[0]!), { draftOnly: true });
    await setWms('view_only');
    const fresh = await failure(createBill(w.roles.bookkeeper, matched(PO_LINE[1]!), { draftOnly: true }));
    expect(fresh).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/view only/) });
    const changed = await failure(
      updateBill(w.roles.bookkeeper, saved.id, matched(PO_LINE[1]!), await versionOf(saved.id), {
        draftOnly: true,
      }),
    );
    expect(changed).toMatchObject({ code: 'VALIDATION', message: expect.stringMatching(/view only/) });
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[0]]);
    await updateBill(w.roles.bookkeeper, saved.id, matched(PO_LINE[0]!, 5200), await versionOf(saved.id), {
      draftOnly: true,
    });
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[0]]);
    // The same line sent in upper case is still the match it had.
    await updateBill(
      w.roles.bookkeeper,
      saved.id,
      matched(PO_LINE[0]!.toUpperCase(), 5300),
      await versionOf(saved.id),
      { draftOnly: true },
    );
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[0]]);
    // Removing the match and entering a bill with none both stay open.
    await updateBill(w.roles.bookkeeper, saved.id, matched(null, 5200), await versionOf(saved.id), {
      draftOnly: true,
    });
    expect(await matchesOf(saved.id)).toEqual([null]);
    const plain = await createBill(w.roles.bookkeeper, matched(null), { draftOnly: true });
    expect(await matchesOf(plain.id)).toEqual([null]);
  });

  it('refuses a new match while WMS is locked, and keeps the match a bill already has', async () => {
    await setWms('full');
    const saved = await createBill(w.roles.bookkeeper, matched(PO_LINE[0]!, 7100), { draftOnly: true });
    await setWms('locked');
    expect(
      (await failure(createBill(w.roles.bookkeeper, matched(PO_LINE[1]!, 7200), { draftOnly: true })))?.code,
    ).toBe('VALIDATION');
    expect(
      (
        await failure(
          updateBill(w.roles.bookkeeper, saved.id, matched(PO_LINE[1]!, 7100), await versionOf(saved.id), {
            draftOnly: true,
          }),
        )
      )?.code,
    ).toBe('VALIDATION');
    await updateBill(w.roles.bookkeeper, saved.id, matched(PO_LINE[0]!, 7300), await versionOf(saved.id), {
      draftOnly: true,
    });
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[0]]);
  });

  it('saves a new or changed match with WMS at full access', async () => {
    await setWms('full');
    const saved = await createBill(w.roles.bookkeeper, matched(PO_LINE[1]!, 6100), { draftOnly: true });
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[1]]);
    await updateBill(w.roles.bookkeeper, saved.id, matched(PO_LINE[0]!, 6100), await versionOf(saved.id), {
      draftOnly: true,
    });
    expect(await matchesOf(saved.id)).toEqual([PO_LINE[0]]);
  });
});

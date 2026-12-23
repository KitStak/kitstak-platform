/**
 * DB-09: an approved bill keeps the vendor it was approved with. Renaming the vendor later changes
 * drafts and new bills only. The database refuses a change of the vendor or of the stored name
 * (Ledger 0037, KL012); a wrong bill is voided and entered again.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { approveBill, voidBill } from '@/server/domain/bill-approval';
import { recordBillPayment } from '@/server/domain/bill-payments';
import { getBillDetail, listBills } from '@/server/domain/bill-reads';
import { createBill, updateBill, type BillInput } from '@/server/domain/bills';
import { checkDocImport, commitImport } from '@/server/domain/doc-import';
import { setOpeningDate } from '@/server/domain/opening';
import { asDomainError } from '@/server/domain/posting';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor, getVendor, updateVendor, type VendorInput } from '@/server/domain/vendors';
import { monthEnd } from '@/lib/calc/accrual';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const MIGRATION = path.join(__dirname, '../../../drizzle/0037_bill_vendor_copy.sql');

describe.skipIf(!ready)('an approved bill keeps its vendor (DB-09)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let supplies: string;

  const vendorInput = (name: string): VendorInput => ({
    name,
    kinds: ['supplier'],
    email: null,
    phone: null,
    address: null,
    notes: null,
    termsId: null,
    defaultAccountId: supplies,
    tracks1099: false,
    w9OnFile: false,
  });

  const billInput = (vendorId: string, extra: Partial<BillInput> = {}): BillInput => ({
    kind: 'bill',
    vendorId,
    vendorRef: null,
    billDate: today,
    dueDate: null,
    termsId: null,
    memo: null,
    lines: [
      {
        description: 'Boxes',
        accountId: supplies,
        quantity: null,
        unitPrice: null,
        amountCents: BigInt(12_500),
      },
    ],
    ...extra,
  });

  async function rename(vendorId: string, name: string) {
    const now = await getVendor(owner, vendorId);
    await updateVendor(owner, vendorId, vendorInput(name), { version: now.version });
  }

  const row = async (id: string) =>
    (
      await org.query<{ vendor_id: string; vendor_name: string | null; status: string; version: number }>(
        'select vendor_id, vendor_name, status, version from ledger.bills where org_id = $1 and id = $2',
        [org.orgId, id],
      )
    )[0]!;

  beforeAll(async () => {
    vi.stubEnv('LEDGER_DB_GUARD', '1');
    org = await createTestOrg('ledger-bill-vendor');
    owner = await org.member('owner', 'Bill Vendor Owner');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    [{ id: supplies }] = (await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    )) as [{ id: string }];
  }, 60_000);

  afterAll(async () => {
    await org?.destroy();
  }, 120_000);

  it('shows the name it was approved with, while a draft follows the vendor', async () => {
    const vendorId = await createVendor(owner, vendorInput('Corner Supply'));
    const approved = await createBill(owner, billInput(vendorId));
    const credit = await createBill(owner, billInput(vendorId, { kind: 'vendor_credit' }));
    const draft = await createBill(owner, billInput(vendorId, { vendorRef: 'D-1' }), {
      allowDuplicate: true,
    });
    await approveBill(owner, approved.id);
    await approveBill(owner, credit.id);
    expect((await row(draft.id)).vendor_name).toBeNull();

    await rename(vendorId, 'Corner Holdings');

    for (const saved of [approved, credit]) {
      expect((await getBillDetail(owner, saved.number))!.vendor.name).toBe('Corner Supply');
    }
    expect((await getBillDetail(owner, draft.number))!.vendor.name).toBe('Corner Holdings');

    const names = new Map(
      (await listBills(owner, { tab: 'all', vendorId })).rows.map((bill) => [bill.id, bill.vendorName]),
    );
    expect(names.get(approved.id)).toBe('Corner Supply');
    expect(names.get(draft.id)).toBe('Corner Holdings');
    // A search finds it by the name on the bill and by the vendor's name of today.
    for (const q of ['Corner Supply', 'Corner Holdings'])
      expect((await listBills(owner, { tab: 'all', q })).rows.map((bill) => bill.id)).toContain(approved.id);

    // The draft takes the name of the day it is approved.
    await approveBill(owner, draft.id);
    await rename(vendorId, 'Corner Three');
    // Approval copied the name, so the later rename does not reach the bill.
    expect((await getBillDetail(owner, draft.number))!.vendor.name).toBe('Corner Holdings');
  });

  it('refuses another vendor or name in the database, and still lets the bill be paid', async () => {
    const vendorId = await createVendor(owner, vendorInput('Lock Supply'));
    const otherId = await createVendor(owner, vendorInput('Someone Else'));
    const saved = await createBill(owner, billInput(vendorId));

    // A draft is free.
    await org.query('update ledger.bills set vendor_id = $2 where id = $1', [saved.id, otherId]);
    await org.query('update ledger.bills set vendor_id = $2 where id = $1', [saved.id, vendorId]);
    await approveBill(owner, saved.id);

    // The month is open, so the closed month guard (KL003) is not what refuses these.
    for (const [change, value] of [
      ['vendor_id = $2', otherId],
      ['vendor_name = $2', 'Someone Else'],
      ['vendor_name = $2', null],
    ])
      await expect(
        org.query(`update ledger.bills set ${change} where id = $1`, [saved.id, value]),
      ).rejects.toMatchObject({ code: 'KL012', message: 'bill_vendor_locked' });
    expect(await row(saved.id)).toMatchObject({ vendor_id: vendorId, vendor_name: 'Lock Supply' });

    const [bank] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and subtype = 'bank' order by number limit 1`,
      [org.orgId],
    );
    await recordBillPayment(owner, {
      vendorId,
      paidOn: today,
      method: 'check',
      reference: null,
      accountId: bank!.id,
      memo: null,
      applications: [{ billId: saved.id, amountCents: BigInt(12_500) }],
    });
    expect(await row(saved.id)).toMatchObject({ status: 'paid', vendor_name: 'Lock Supply' });
  });

  it('answers with the way to correct it, and voiding and entering it again works', async () => {
    const wrongId = await createVendor(owner, vendorInput('Wrong Vendor'));
    const rightId = await createVendor(owner, vendorInput('Right Vendor'));
    const saved = await createBill(owner, billInput(wrongId, { vendorRef: 'INV-77' }));
    await approveBill(owner, saved.id);

    const { version } = await row(saved.id);
    await expect(
      updateBill(owner, saved.id, billInput(rightId, { vendorRef: 'INV-77' }), version),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('Void it and enter it again if it is wrong.'),
    });
    const refused = await org
      .query('update ledger.bills set vendor_id = $2 where id = $1', [saved.id, rightId])
      .catch((error: unknown) => error);
    expect(asDomainError(refused)).toMatchObject({
      code: 'CONFLICT',
      message: 'The vendor on an approved bill is fixed. Void the bill and enter it again to change it.',
    });

    await voidBill(owner, saved.id, 'Wrong vendor');
    const again = await createBill(owner, billInput(rightId, { vendorRef: 'INV-77' }));
    await approveBill(owner, again.id);
    expect(await row(saved.id)).toMatchObject({ status: 'void', vendor_name: 'Wrong Vendor' });
    expect(await row(again.id)).toMatchObject({ status: 'approved', vendor_name: 'Right Vendor' });
  });

  it('takes the name on the open bills import', async () => {
    const vendorId = await createVendor(owner, vendorInput('Opening Supply'));
    const month = addMonths(today.slice(0, 7), -3);
    await setOpeningDate(owner, monthEnd(month));
    const checked = await checkDocImport(owner, {
      stream: 'open_bills',
      fileName: 'ap.csv',
      text: `Num,Vendor,Date,Due,Amount,Open balance\nOB-9,Opening Supply,${month}-05,${month}-20,300.00,300.00\n`,
      options: { expectedCents: '30000' },
    });
    expect(checked.counts).toMatchObject({ create: 1, error: 0 });
    await commitImport(owner, checked.batchId, { skipBadRows: false });
    await rename(vendorId, 'Opening Holdings');
    expect(
      await org.query('select status, vendor_name from ledger.bills where org_id = $1 and vendor_id = $2', [
        org.orgId,
        vendorId,
      ]),
    ).toEqual([{ status: 'approved', vendor_name: 'Opening Supply' }]);
  });

  it('backfills approved bills once, and a bill with no copy reads the vendor live', async () => {
    const vendorId = await createVendor(owner, vendorInput('Backfill Supply'));
    const approved = await createBill(owner, billInput(vendorId));
    const draft = await createBill(owner, billInput(vendorId, { vendorRef: 'D-2' }), {
      allowDuplicate: true,
    });
    await approveBill(owner, approved.id);
    const statements = fs
      .readFileSync(MIGRATION, 'utf8')
      .split(/^\s*-->\s*statement-breakpoint\s*$/m)
      .map((statement) => statement.trim())
      .filter(Boolean);

    // One transaction, rolled back: the run never touches another suite's rows for good.
    const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await client.connect();
    const names = async () =>
      (
        await client.query<{ vendor_name: string | null }>(
          'select vendor_name from ledger.bills where id = any($1::uuid[]) order by array_position($1::uuid[], id)',
          [[approved.id, draft.id]],
        )
      ).rows.map((bill) => bill.vendor_name);
    const migrate = async (today: string) => {
      await client.query('update core.vendors set name = $2 where id = $1', [vendorId, today]);
      // Deferred checks fire now, so the ALTER of the run does not meet pending trigger events.
      await client.query('set constraints all immediate');
      for (const statement of statements) await client.query(statement);
    };
    try {
      await client.query('begin');
      await client.query(`select set_config('ledger.allow_purge', 'on', true)`);
      await client.query('update ledger.bills set vendor_name = null where id = $1', [approved.id]);
      await client.query(`select set_config('ledger.allow_purge', 'off', true)`);
      await migrate('Backfill Today');
      expect(await names()).toEqual(['Backfill Today', null]);
      await migrate('Backfill Later');
      expect(await names()).toEqual(['Backfill Today', null]);
    } finally {
      await client.query('rollback').catch(() => undefined);
      await client.end();
    }
  });
});

/**
 * F-128 on the real database: a bill line only links a purchase order line of the workspace's own
 * warehouse, and the code saved with it is the warehouse's. Two throwaway orgs, each with a
 * throwaway warehouse schema made with `CREATE TABLE ... (LIKE wms.<table>)` (as in
 * bills.db.test.ts), and a third org with no warehouse at all.
 *
 *   - another org's purchase order line id is refused;
 *   - a made up code from the screen is ignored and replaced by the warehouse's code;
 *   - an own line id is saved with the warehouse's code;
 *   - on an edit, a link the bill already had is kept as stored, code included;
 *   - an org without a warehouse cannot add a new link;
 *   - when its own warehouse cannot be read, the save is refused with "try again", not "no warehouse";
 *   - a Pulse job that is not the org's own is refused on a bill line.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor } from '@/server/domain/vendors';
import { createBill, updateBill, type BillInput, type BillLineInput } from '@/server/domain/bills';
import { isDomainError } from '@/server/errors';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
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

interface Books {
  readonly org: TestOrg;
  readonly owner: DomainContext;
  readonly expense: string;
  readonly vendorId: string;
  schema: string | null;
}

async function books(label: string): Promise<Books> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'PO Links Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const [account] = await org.query<{ id: string }>(
    `select id from ledger.accounts where org_id = $1 and number = '5200'`,
    [org.orgId],
  );
  const vendorId = await createVendor(owner, {
    name: 'Ridgeway Packaging',
    kinds: ['supplier'],
    email: null,
    phone: null,
    address: null,
    notes: null,
    termsId: null,
    defaultAccountId: account!.id,
    tracks1099: false,
    w9OnFile: false,
  });
  return { org, owner, expense: account!.id, vendorId, schema: null };
}

/** A warehouse schema for the org with one purchase order line, registered in `core.wms_tenants`. */
async function warehouse(b: Books, poCode: string): Promise<string> {
  const schema = `wms_${b.org.orgId.replace(/-/g, '')}`;
  b.schema = schema;
  const q = b.org.query;
  await q(`create schema "${schema}"`);
  for (const table of ['purchase_orders', 'purchase_order_lines', 'receipts', 'products'])
    await q(`create table "${schema}"."${table}" (like wms."${table}" including defaults)`);
  await q(`insert into core.wms_tenants (org_id, schema_name, status) values ($1, $2, 'active')`, [
    b.org.orgId,
    schema,
  ]);
  const po = randomUUID();
  const line = randomUUID();
  await q(`insert into "${schema}".purchase_orders select * from wms.purchase_orders limit 1`);
  await q(`update "${schema}".purchase_orders set id = $1, code = $2, cancelled_at = null`, [po, poCode]);
  await q(`insert into "${schema}".purchase_order_lines select * from wms.purchase_order_lines limit 1`);
  await q(
    `update "${schema}".purchase_order_lines set id = $1, purchase_order_id = $2, ordered_quantity = 10, received_quantity = 10, unit_cost = 2.5`,
    [line, po],
  );
  return line;
}

async function drop(b: Books): Promise<void> {
  await b.org.query(`delete from core.wms_tenants where org_id = $1`, [b.org.orgId]).catch(() => undefined);
  if (b.schema) await b.org.query(`drop schema if exists "${b.schema}" cascade`).catch(() => undefined);
  await b.org.destroy();
}

const poLine = (b: Books, id: string | null, code: string | null): BillLineInput => ({
  description: 'Paper filters',
  accountId: b.expense,
  quantity: '10',
  unitPrice: '2.50',
  amountCents: null,
  wmsPoLineId: id,
  wmsPoCode: code,
});

const bill = (b: Books, vendorRef: string, lines: readonly BillLineInput[]): BillInput => ({
  kind: 'bill',
  vendorId: b.vendorId,
  vendorRef,
  billDate: today,
  dueDate: null,
  termsId: null,
  memo: null,
  lines,
});

async function storedLines(b: Books, billId: string) {
  return b.org.query<{ wms_po_line_id: string | null; wms_po_code: string | null }>(
    `select wms_po_line_id::text, wms_po_code from ledger.bill_lines where org_id = $1 and bill_id = $2 order by position`,
    [b.org.orgId, billId],
  );
}

async function version(b: Books, billId: string): Promise<number> {
  const [row] = await b.org.query<{ version: number }>(
    `select version from ledger.bills where org_id = $1 and id = $2`,
    [b.org.orgId, billId],
  );
  return row!.version;
}

describe.skipIf(!ready)('a bill line only links the org own purchase order line (F-128)', () => {
  let mine: Books;
  let theirs: Books;
  let none: Books;
  let myLine: string;
  let theirLine: string;

  beforeAll(async () => {
    mine = await books('po-links-mine');
    theirs = await books('po-links-theirs');
    none = await books('po-links-none');
    myLine = await warehouse(mine, 'PO-MINE-1');
    theirLine = await warehouse(theirs, 'PO-THEIRS-1');
  });

  afterAll(async () => {
    for (const b of [mine, theirs, none]) if (b) await drop(b);
  });

  it("refuses another org's purchase order line id", async () => {
    const refused = await failure(
      createBill(mine.owner, bill(mine, 'F128-FOREIGN', [poLine(mine, theirLine, 'PO-THEIRS-1')])),
    );
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.message).toBe(
      "That purchase order line is not in this workspace's warehouse. Pick it again.",
    );
    expect(refused?.fields?.['lines.0.wmsPoLineId']).toBe('Pick it again.');
    const [count] = await mine.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.bills where org_id = $1 and vendor_ref = 'F128-FOREIGN'`,
      [mine.org.orgId],
    );
    expect(count!.n).toBe(0);
  });

  it('saves an own line id with the warehouse code, ignoring a made up one', async () => {
    const saved = await createBill(
      mine.owner,
      bill(mine, 'F128-OWN', [
        poLine(mine, myLine.toUpperCase(), 'PO-I-MADE-UP'),
        poLine(mine, null, 'PO-X'),
      ]),
    );
    expect(await storedLines(mine, saved.id)).toEqual([
      { wms_po_line_id: myLine, wms_po_code: 'PO-MINE-1' },
      { wms_po_line_id: null, wms_po_code: null },
    ]);
  });

  it('keeps a link the bill already had on an edit, and checks a changed one', async () => {
    const saved = await createBill(mine.owner, bill(mine, 'F128-EDIT', [poLine(mine, myLine, null)]));
    // An old row from before the check: another org's line id and a code typed on the screen.
    await mine.org.query(
      `update ledger.bill_lines set wms_po_line_id = $3, wms_po_code = 'PO-OLD-1' where org_id = $1 and bill_id = $2`,
      [mine.org.orgId, saved.id, theirLine],
    );
    await updateBill(
      mine.owner,
      saved.id,
      bill(mine, 'F128-EDIT', [
        { ...poLine(mine, theirLine, 'PO-I-MADE-UP'), description: 'Filters, edited' },
      ]),
      await version(mine, saved.id),
    );
    expect(await storedLines(mine, saved.id)).toEqual([
      { wms_po_line_id: theirLine, wms_po_code: 'PO-OLD-1' },
    ]);

    // Pointing the line at another id is a new link: checked again, and the foreign one is refused.
    const other = randomUUID();
    const refused = await failure(
      updateBill(
        mine.owner,
        saved.id,
        bill(mine, 'F128-EDIT', [poLine(mine, other, 'PO-OLD-1')]),
        await version(mine, saved.id),
      ),
    );
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.fields?.['lines.0.wmsPoLineId']).toBe('Pick it again.');
    // Back to its own line: the warehouse code is taken.
    await updateBill(
      mine.owner,
      saved.id,
      bill(mine, 'F128-EDIT', [poLine(mine, myLine, 'PO-I-MADE-UP')]),
      await version(mine, saved.id),
    );
    expect(await storedLines(mine, saved.id)).toEqual([{ wms_po_line_id: myLine, wms_po_code: 'PO-MINE-1' }]);
  });

  it('refuses a new link for an org without a warehouse, and keeps an old one', async () => {
    const refused = await failure(
      createBill(none.owner, bill(none, 'F128-NONE', [poLine(none, myLine, 'PO-I-MADE-UP')])),
    );
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.message).toBe(
      'This workspace has no warehouse purchase orders to match, so this line cannot point at one. Take the purchase order off the line.',
    );
    expect(refused?.fields?.['lines.0.wmsPoLineId']).toBe('No warehouse to match.');

    const saved = await createBill(none.owner, bill(none, 'F128-NONE-OLD', [poLine(none, null, null)]));
    await none.org.query(
      `update ledger.bill_lines set wms_po_line_id = $3, wms_po_code = 'PO-OLD-2' where org_id = $1 and bill_id = $2`,
      [none.org.orgId, saved.id, theirLine],
    );
    await updateBill(
      none.owner,
      saved.id,
      bill(none, 'F128-NONE-OLD', [poLine(none, theirLine, 'PO-I-MADE-UP')]),
      await version(none, saved.id),
    );
    expect(await storedLines(none, saved.id)).toEqual([
      { wms_po_line_id: theirLine, wms_po_code: 'PO-OLD-2' },
    ]);
  });

  it('says try again, not no warehouse, when the warehouse read fails', async () => {
    const broken = await books('po-links-broken');
    try {
      const line = await warehouse(broken, 'PO-BROKEN-1');
      // The reader's query names this column: renaming it makes the read throw (and fail soft).
      await broken.org.query(
        `alter table "${broken.schema}".purchase_order_lines rename column unit_cost to unit_cost_gone`,
      );
      const refused = await failure(
        createBill(broken.owner, bill(broken, 'F128-BROKEN', [poLine(broken, line, 'PO-BROKEN-1')])),
      );
      expect(refused?.code).toBe('VALIDATION');
      expect(refused?.message).toBe(
        'Ledger could not check the purchase order line in the warehouse just now. Try again.',
      );
      expect(refused?.fields?.['lines.0.wmsPoLineId']).toBe('Could not check it. Try again.');
    } finally {
      await drop(broken);
    }
  });

  it('refuses a Pulse job that is not the org own on a bill line', async () => {
    const refused = await failure(
      createBill(
        mine.owner,
        bill(mine, 'F128-JOB', [{ ...poLine(mine, null, null), pulseJobId: randomUUID() }]),
      ),
    );
    expect(refused?.code).toBe('VALIDATION');
    expect(refused?.fields?.['lines.0.pulseJobId']).toBe('Pick the job again.');
  });
});

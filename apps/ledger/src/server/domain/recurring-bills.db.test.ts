/**
 * Recurring bills (docs/integration/OVERHEAD.md 4) on the real database with the guard on:
 *   - a tick makes one draft per run; a second tick, or a rerun of the same date, makes nothing new;
 *   - the draft is a draft: never approved (even for a vendor set to approve on entry), nothing
 *     posted, no email;
 *   - a run dated in a closed month is skipped and counted, the rest still run;
 *   - a paused template and one past its end date do nothing;
 *   - a template started months back catches up, one draft per month;
 *   - saving checks the vendor, the lines and the dates, and needs `bill:enter`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createVendor } from '@/server/domain/vendors';
import { ensureLedgerSetup } from '@/server/domain/setup';
import {
  getRecurringBill,
  listRecurringBills,
  makeDueRecurringBills,
  runRecurringBillsNow,
  saveRecurringBill,
  setRecurringBillActive,
  type RecurringBillInput,
} from '@/server/domain/recurring-bills';
import { isDomainError } from '@/server/errors';
import { addMonths } from '@/lib/calc/close';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const month = today.slice(0, 7);
const firstOf = (m: string) => `${m}-01`;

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
  readonly org: TestOrg;
  readonly owner: DomainContext;
  readonly tick: DomainContext;
  readonly vendorId: string;
  readonly rentId: string;
}

async function makeWorld(label: string): Promise<World> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Recurring Owner');
  await ensureLedgerSetup(org.orgId);
  await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
  const [rent] = await org.query<{ id: string }>(
    `select id from ledger.accounts where org_id = $1 and number = '6000'`,
    [org.orgId],
  );
  const vendorId = await createVendor(owner, {
    name: 'Harbor Landlord LLC',
    kinds: ['supplier'],
    email: 'rent@harbor.example',
    phone: null,
    address: null,
    notes: null,
    termsId: null,
    defaultAccountId: rent!.id,
    tracks1099: false,
    w9OnFile: false,
  });
  // The cron tick acts as Ledger itself, with no person (cron.ts automationContext).
  const tick: DomainContext = {
    orgId: org.orgId,
    orgSlug: org.slug,
    userId: 'automation',
    userName: 'Ledger',
    orgRole: 'owner',
    actorKind: 'automation',
  };
  return { org, owner, tick, vendorId, rentId: rent!.id };
}

const rentInput = (w: World, extra: Partial<RecurringBillInput> = {}): RecurringBillInput => ({
  vendorId: w.vendorId,
  name: 'Shop rent',
  cadence: 'monthly',
  weekday: null,
  dayOfMonth: 1,
  lastDay: false,
  monthOfQuarter: null,
  startDate: firstOf(month),
  endDate: null,
  termsId: null,
  memo: 'Unit 4',
  lines: [{ description: 'Shop rent', accountId: w.rentId, amountCents: BigInt(250000) }],
  ...extra,
});

const billsOf = (w: World, id: string) =>
  w.org.query<{
    id: string;
    status: string;
    bill_date: string;
    total_cents: string;
    source: string;
    source_ref: string;
    approved_at: string | null;
  }>(
    `select id, status, bill_date::text, total_cents::text, source, source_ref, approved_at::text from ledger.bills where org_id = $1 and source_ref like $2 order by bill_date`,
    [w.org.orgId, `rbill:${id}:%`],
  );

describe.skipIf(!ready)('recurring bills make drafts, once per run', () => {
  let w: World;
  let id = '';
  beforeAll(async () => {
    w = await makeWorld('recurring-bills');
    // A vendor set to approve on entry: the run must still leave a draft.
    await w.org.query(
      `update ledger.vendor_profiles set auto_approve = true where org_id = $1 and vendor_id = $2`,
      [w.org.orgId, w.vendorId],
    );
    id = await saveRecurringBill(w.owner, null, rentInput(w), null);
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  it('makes one draft on the first tick and nothing on the second', async () => {
    const first = await makeDueRecurringBills(w.tick, today);
    expect(first).toMatchObject({ made: 1, alreadyMade: 0, closedMonth: 0, failed: 0 });
    const second = await makeDueRecurringBills(w.tick, today);
    expect(second).toMatchObject({ made: 0, alreadyMade: 0, closedMonth: 0, failed: 0 });
    const bills = await billsOf(w, id);
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({
      status: 'draft',
      bill_date: firstOf(month),
      total_cents: '250000',
      source: 'recurring',
      source_ref: `rbill:${id}:${firstOf(month)}`,
      approved_at: null,
    });
    const template = await getRecurringBill(w.owner, id);
    expect(template?.nextRunDate).toBe(firstOf(addMonths(month, 1)));
    expect(template?.bills.map((bill) => bill.id)).toEqual([bills[0]!.id]);
  });

  it('never makes the same run twice, even when the next run date is moved back', async () => {
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      firstOf(month),
    ]);
    expect(await makeDueRecurringBills(w.tick, today)).toMatchObject({ made: 0, alreadyMade: 1 });
    // A person deleting the draft is respected: the run is not made again.
    await w.org.query(`update ledger.bills set deleted_at = now() where org_id = $1 and source_ref = $2`, [
      w.org.orgId,
      `rbill:${id}:${firstOf(month)}`,
    ]);
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      firstOf(month),
    ]);
    expect(await makeDueRecurringBills(w.tick, today)).toMatchObject({ made: 0, alreadyMade: 1 });
    await w.org.query(`update ledger.bills set deleted_at = null where org_id = $1 and source_ref = $2`, [
      w.org.orgId,
      `rbill:${id}:${firstOf(month)}`,
    ]);
  });

  it('posts nothing and sends nothing: the draft waits for a person', async () => {
    const [bill] = await billsOf(w, id);
    const posted = await w.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.journal_entries where org_id = $1 and source_id = $2`,
      [w.org.orgId, bill!.id],
    );
    expect(posted[0]!.n).toBe(0);
    const entries = await w.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.journal_entries where org_id = $1`,
      [w.org.orgId],
    );
    expect(entries[0]!.n).toBe(0);
    const emails = await w.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.emails where org_id = $1`,
      [w.org.orgId],
    );
    expect(emails[0]!.n).toBe(0);
    const ran = await w.org.query<{ n: number }>(
      `select count(*)::int as n from ledger.activity where org_id = $1 and verb = 'recurring_bill.ran' and entity_id = $2`,
      [w.org.orgId, id],
    );
    expect(ran[0]!.n).toBe(1);
  });

  it('does nothing while paused, and lists the template with its monthly amount', async () => {
    await setRecurringBillActive(w.owner, id, false);
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      firstOf(addMonths(month, -1)),
    ]);
    expect(await makeDueRecurringBills(w.tick, today)).toMatchObject({ made: 0, alreadyMade: 0 });
    const [row] = await listRecurringBills(w.owner);
    expect(row).toMatchObject({
      id,
      active: false,
      totalCents: '250000',
      monthlyCents: '250000',
      nextRunDate: firstOf(addMonths(month, -1)),
    });
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      firstOf(addMonths(month, 1)),
    ]);
    await setRecurringBillActive(w.owner, id, true);
  });

  it('resumed after a long pause, starts again from today instead of making the missed months', async () => {
    const before = await w.org.query<{ next: string }>(
      `select next_run_date::text as next from ledger.recurring_bills where id = $1`,
      [id],
    );
    await setRecurringBillActive(w.owner, id, false);
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      firstOf(addMonths(month, -4)),
    ]);
    await setRecurringBillActive(w.owner, id, true);
    const [after] = await w.org.query<{ next: string }>(
      `select next_run_date::text as next from ledger.recurring_bills where id = $1`,
      [id],
    );
    expect(after!.next >= today).toBe(true);
    await w.org.query(`update ledger.recurring_bills set next_run_date = $2 where id = $1`, [
      id,
      before[0]!.next,
    ]);
  });

  it('stops after its end date', async () => {
    const last = firstOf(addMonths(month, -1));
    const ended = await saveRecurringBill(
      w.owner,
      null,
      rentInput(w, { name: 'Old storage unit', startDate: last, endDate: addDays(last, 10) }),
      null,
    );
    expect(await makeDueRecurringBills(w.tick, today)).toMatchObject({ made: 1 });
    expect((await billsOf(w, ended)).map((bill) => bill.bill_date)).toEqual([last]);
    expect(await makeDueRecurringBills(w.tick, today)).toMatchObject({ made: 0 });
    expect((await listRecurringBills(w.owner)).find((row) => row.id === ended)?.ended).toBe(true);
  });

  it('refuses a bad template and a person without bill:enter', async () => {
    expect((await failure(saveRecurringBill(w.owner, null, rentInput(w, { lines: [] }), null)))?.code).toBe(
      'VALIDATION',
    );
    expect(
      (
        await failure(
          saveRecurringBill(
            w.owner,
            null,
            rentInput(w, {
              lines: [{ description: 'Nothing', accountId: w.rentId, amountCents: BigInt(0) }],
            }),
            null,
          ),
        )
      )?.code,
    ).toBe('VALIDATION');
    expect(
      (
        await failure(
          saveRecurringBill(w.owner, null, rentInput(w, { startDate: addDays(today, -200) }), null),
        )
      )?.code,
    ).toBe('VALIDATION');
    const [checking] = await w.org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '1000'`,
      [w.org.orgId],
    );
    expect(
      (
        await failure(
          saveRecurringBill(
            w.owner,
            null,
            rentInput(w, {
              lines: [{ description: 'Bank', accountId: checking!.id, amountCents: BigInt(100) }],
            }),
            null,
          ),
        )
      )?.code,
    ).toBe('VALIDATION');
    const approver = await w.org.member('member', 'Recurring Approver');
    await w.org.query('insert into ledger.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      w.org.orgId,
      approver.userId,
      'approver',
    ]);
    expect((await failure(saveRecurringBill(approver, null, rentInput(w), null)))?.code).toBe('FORBIDDEN');
    expect((await failure(runRecurringBillsNow(approver)))?.code).toBe('FORBIDDEN');
  });
});

describe.skipIf(!ready)('recurring bills catch up across months and skip a closed month', () => {
  let w: World;
  beforeAll(async () => {
    w = await makeWorld('recurring-bills-catch-up');
  });
  afterAll(async () => {
    await w?.org.destroy();
  });

  it('makes one draft for each month since the start, skipping and counting the closed one', async () => {
    const twoBack = addMonths(month, -2);
    await w.org.query(
      `insert into ledger.periods (org_id, period_month, status, closed_at) values ($1, $2::date, 'closed', now())
         on conflict (org_id, period_month) do update set status = 'closed', closed_at = now()`,
      [w.org.orgId, firstOf(twoBack)],
    );
    const id = await saveRecurringBill(w.owner, null, rentInput(w, { startDate: firstOf(twoBack) }), null);
    const run = await runRecurringBillsNow(w.owner);
    expect(run).toMatchObject({ made: 2, alreadyMade: 0, closedMonth: 1, failed: 0 });
    expect((await billsOf(w, id)).map((bill) => bill.bill_date)).toEqual([
      firstOf(addMonths(month, -1)),
      firstOf(month),
    ]);
    expect((await getRecurringBill(w.owner, id))?.nextRunDate).toBe(firstOf(addMonths(month, 1)));
    expect(await runRecurringBillsNow(w.owner)).toMatchObject({ made: 0, closedMonth: 0 });
  });
});

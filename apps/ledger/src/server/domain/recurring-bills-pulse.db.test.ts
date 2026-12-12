/**
 * F-130 on Ledger's side: back at full access after a view only time, a recurring bill catches up
 * every run it missed (its next run date did not move while view only). A run for a month Pulse's
 * own repeating costs already counted is still made as a draft, so the books stay whole, but the
 * draft is flagged for a person (`checks.pulseRepeat`, the bill page words) and, being a draft,
 * never reaches Pulse: each month counts once in Pulse until a person decides. The flag on the
 * bill page is read live, so it goes once Pulse's cost is deleted.
 *
 * Pulse's rows are written straight into `pulse.cost_entries` the way its repeating cost run saves
 * them (`source = 'system'`, `source_ref = repeat:<id>:<YYYY-MM>`). Pulse's own side (it never
 * makes a month Ledger covered) is in `apps/pulse/src/server/domain/repeats-handover.db.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { feedForPulse, type BridgeExecutor } from '@kitstak/ledger-bridge';
import { db } from '@/server/db';
import { asSystem } from '@/server/db/scope';
import { dbGuardStatus } from '@/server/db/system';
import { createVendor } from '@/server/domain/vendors';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { getBillDetail } from '@/server/domain/bill-reads';
import { makeDueRecurringBills, saveRecurringBill } from '@/server/domain/recurring-bills';
import { addMonths } from '@/lib/calc/close';
import { todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const month = today.slice(0, 7);
const back = (n: number) => addMonths(month, -n);
const firstOf = (m: string) => `${m}-01`;

describe.skipIf(!ready)('F-130: Ledger flags a catch up draft for a month Pulse already counted', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let tick: DomainContext;
  let templateId = '';
  const pulseTemplate = randomUUID();

  const bills = () =>
    org.query<{
      id: string;
      number: string;
      bill_date: string;
      status: string;
      flag: Record<string, unknown> | null;
    }>(
      `select id, number, bill_date::text, status, checks -> 'pulseRepeat' as flag from ledger.bills
        where org_id = $1 and source = 'recurring' and source_ref like $2 order by bill_date`,
      [org.orgId, `rbill:${templateId}:%`],
    );

  /** One cost row of Pulse's own repeating cost for `m` (`YYYY-MM`), as its run saves it. */
  const pulseRepeat = (m: string, category: string, cents: number, deleted = false) =>
    org.query(
      `insert into pulse.cost_entries (org_id, scope, cost_date, category, amount_cents, source, source_ref, deleted_at)
       values ($1, 'company', $2::date, $3, $4, 'system', $5, ${deleted ? 'now()' : 'null'})`,
      [org.orgId, firstOf(m), category, cents, `repeat:${pulseTemplate}:${m}`],
    );

  beforeAll(async () => {
    org = await createTestOrg('recurring-pulse');
    owner = await org.member('owner', 'Fran Flag');
    await ensureLedgerSetup(org.orgId);
    await org.query(`update ledger.settings set timezone = 'UTC' where org_id = $1`, [org.orgId]);
    const [rent] = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '6000'`,
      [org.orgId],
    );
    const vendorId = await createVendor(owner, {
      name: 'Harbor Properties',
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
    tick = {
      orgId: org.orgId,
      orgSlug: org.slug,
      userId: 'automation',
      userName: 'Ledger',
      orgRole: 'owner',
      actorKind: 'automation',
    };
    templateId = await saveRecurringBill(
      owner,
      null,
      {
        vendorId,
        name: 'Shop rent',
        cadence: 'monthly',
        weekday: null,
        dayOfMonth: 1,
        lastDay: false,
        monthOfQuarter: null,
        startDate: firstOf(month),
        endDate: null,
        termsId: null,
        memo: null,
        lines: [{ description: 'Shop rent', accountId: rent!.id, amountCents: BigInt(150000) }],
      },
      null,
    );
    // Ledger last ran 3 months back, then was view only: its next run date stayed there.
    await org.query(
      `update ledger.recurring_bills set next_run_date = $2::date where org_id = $1 and id = $3`,
      [org.orgId, firstOf(back(3)), templateId],
    );
    // While Ledger was view only, Pulse made rent for 2 and 1 months back. Its row for 3 months back
    // was deleted by a person (it does not count), and this month is Ledger's again.
    await pulseRepeat(back(3), 'rent', 150000, true);
    await pulseRepeat(back(2), 'rent', 150000);
    await pulseRepeat(back(1), 'rent', 150000);
    // Pulse's utilities in the same month is another category: it never flags a rent bill.
    await org.query(
      `insert into pulse.cost_entries (org_id, scope, cost_date, category, amount_cents, source, source_ref)
       values ($1, 'company', $2::date, 'utilities', 4000, 'system', $3)`,
      [org.orgId, firstOf(back(3)), `repeat:${randomUUID()}:${back(3)}`],
    );
  }, 120_000);

  afterAll(async () => {
    await org?.destroy();
  });

  it('makes every missed run, and flags only the months Pulse already counted', async () => {
    const run = await makeDueRecurringBills(tick, today);
    expect(run).toMatchObject({ made: 4, alreadyMade: 0, closedMonth: 0, failed: 0, pulseCounted: 2 });
    const made = await bills();
    // No month is lost: every run from 3 months back to this month has its draft.
    expect(made.map((bill) => [bill.bill_date, bill.status])).toEqual([
      [firstOf(back(3)), 'draft'],
      [firstOf(back(2)), 'draft'],
      [firstOf(back(1)), 'draft'],
      [firstOf(month), 'draft'],
    ]);
    expect(made.map((bill) => (bill.flag ? bill.flag.month : null))).toEqual([null, back(2), back(1), null]);
    expect(made[1]!.flag).toMatchObject({ categories: ['rent'], pulseCents: '150000' });
  });

  it('is idempotent: a rerun makes and flags nothing new', async () => {
    expect(await makeDueRecurringBills(tick, today)).toMatchObject({ made: 0, pulseCounted: 0 });
    expect(await bills()).toHaveLength(4);
  });

  it('keeps the drafts out of Pulse, so each month still counts once there', async () => {
    const feed = await asSystem('test: read the Pulse feed of this workspace', () =>
      feedForPulse(db as unknown as BridgeExecutor, org.orgId, { from: firstOf(back(3)), to: today }),
    );
    expect((feed ?? []).filter((row) => row.kind === 'cost')).toEqual([]);
  });

  it('says so on the bill page, read live from Pulse', async () => {
    const made = await bills();
    const flagged = await getBillDetail(owner, made[1]!.id);
    expect(flagged?.pulseRepeat?.month).toBe(back(2));
    expect(flagged?.pulseRepeat?.words).toMatch(
      /^Pulse already counted rent for \w+ \d{4} with its own repeating cost\./,
    );
    expect(flagged?.pulseRepeat?.words).not.toMatch(/—|–|--/);
    expect((await getBillDetail(owner, made[3]!.id))?.pulseRepeat).toBeNull();
    // A person deletes Pulse's cost for that month: the warning goes, and Ledger's bill is the one that counts.
    await org.query(
      `update pulse.cost_entries set deleted_at = now() where org_id = $1 and source_ref = $2`,
      [org.orgId, `repeat:${pulseTemplate}:${back(2)}`],
    );
    expect((await getBillDetail(owner, made[1]!.id))?.pulseRepeat).toBeNull();
    // A draft made before Pulse counted its month is warned about too (Pulse made this month's run later the same day).
    await pulseRepeat(month, 'rent', 150000);
    expect((await getBillDetail(owner, made[3]!.id))?.pulseRepeat?.month).toBe(month);
  });
});

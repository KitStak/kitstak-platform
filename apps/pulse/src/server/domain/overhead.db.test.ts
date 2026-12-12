/**
 * Overhead (docs/integration/OVERHEAD.md section 3): company costs by category and month with where
 * they came from, the covered numbers equal to `getCompanyBridge` for a whole month, a typed cost
 * beside a Ledger cost flagged, money hidden for a reader who may not see it, and repeating costs:
 * one row a month however often the tick runs, catch up over past months (at most 12 a run), never
 * ahead of today, never in a closed month, and nothing at all while Ledger is connected.
 * Ledger's presence is faked at the bridge (`ledgerAvailability`); the Pulse side runs for real on
 * throwaway orgs. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addMonths, endOfMonth, startOfMonth } from '@/lib/profit/calendar';
import { todayInZone, type DomainContext } from './_shared';

const fake = vi.hoisted(() => ({ ledger: false }));

vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  ledgerAvailability: async () =>
    fake.ledger ? { available: true } : { available: false, reason: 'not_installed' },
}));

const domain = await import('./test-exports');
const ready = await databaseReady();

// Org default time zone (settings.timezone) is America/Chicago.
const today = todayInZone('America/Chicago');
const month = (back: number): string => addMonths(startOfMonth(today), -back);
const day = (back: number, dd: string): string => `${month(back).slice(0, 8)}${dd}`;

describe.skipIf(!ready)('overhead by category and month (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;

  beforeAll(async () => {
    fake.ledger = false;
    org = await createTestOrg('pulse-overhead');
    owner = await org.member('owner', 'Olive Owner');
    viewer = await org.member('member', 'Vera Viewer');
    await domain.setMemberRole(owner, viewer.userId, { role: 'viewer', seesMoney: false });
    await domain.listSites(owner);
    await domain.updateSettings(owner, { sharedCostRule: 'none' });
    const clientId = (await domain.createClient(owner, { name: 'Apex Kits' })).id;
    const crew = (await domain.createLaborClass(owner, { code: 'PACK', name: 'Packer' })).id;
    // $25.00 an hour, of which $5.00 is overhead.
    await domain.createLaborRate(owner, {
      laborClassId: crew,
      effectiveFrom: addMonths(month(0), -24),
      wageCents: 2000,
      payrollTaxBp: 0,
      benefitsBp: 0,
      otherBurdenBp: 0,
      overheadPerHourCents: 500,
      overtimeMultiplier: '1.50',
    });
    const job = await domain.createJob(owner, {
      name: 'Autumn kits',
      clientId,
      status: 'active',
      unitPrice: '10.0000',
    });
    // Two months back: 20 hours on the job (absorbs $100.00) and 4 hours of time not on a job.
    for (const workDate of [day(2, '10'), day(2, '20')])
      await domain.saveProductionEntry(owner, {
        jobId: job.id,
        workDate,
        laborClassId: crew,
        unitsGood: '100',
        hours: '10',
      });
    await domain.saveIndirectEntry(owner, {
      workDate: day(2, '12'),
      laborClassId: crew,
      reason: 'meeting',
      hours: '4',
    });
    // Two months back: rent, utilities and supplies typed in (supplies is not a company kind, so it counts in Other).
    await domain.saveCost(owner, { costDate: day(2, '01'), category: 'rent', amountCents: 90000 });
    await domain.saveCost(owner, { costDate: day(2, '15'), category: 'utilities', amountCents: 10001 });
    await domain.saveCost(owner, { costDate: day(2, '16'), category: 'supplies', amountCents: 500 });
    // Three months back: rent typed, insurance typed AND sent by Ledger (the same bill twice).
    await domain.saveCost(owner, { costDate: day(3, '01'), category: 'rent', amountCents: 90000 });
    await domain.saveCost(owner, { costDate: day(3, '03'), category: 'insurance', amountCents: 20000 });
    await domain.saveCost(
      { ...owner, actorKind: 'integration' },
      {
        costDate: day(3, '04'),
        category: 'insurance',
        amountCents: 20000,
        source: 'ledger',
        sourceRef: 'ledger:line:overhead-test',
      },
    );
    // Last month: equipment from a file. Ledger rent in a month with no typed rent is not a duplicate.
    await domain.saveCost(
      { ...owner },
      { costDate: day(1, '02'), category: 'equipment', amountCents: 3000, source: 'csv' },
    );
    await domain.saveCost(
      { ...owner, actorKind: 'integration' },
      {
        costDate: day(1, '03'),
        category: 'rent',
        amountCents: 95000,
        source: 'ledger',
        sourceRef: 'ledger:line:overhead-rent',
      },
    );
  }, 120_000);

  afterAll(async () => {
    if (org) await org.destroy();
  }, 60_000);

  it('totals every category per month and says where the rows came from', async () => {
    const view = await domain.getOverhead(owner, { today });
    expect(view.months).toHaveLength(13);
    expect(view.months.map((m) => m.month)).toEqual(Array.from({ length: 13 }, (_, i) => month(i)));
    expect(view.months[0]).toMatchObject({ isCurrent: true, totalCents: 0 });
    const two = view.months[2]!;
    expect(two.cells).toMatchObject({
      rent: { cents: 90000, rows: 1 },
      utilities: { cents: 10001, rows: 1 },
      other: { cents: 500, rows: 1 },
      insurance: { cents: 0, rows: 0 },
    });
    expect(two.totalCents).toBe(100501);
    expect(two.sources).toEqual({ typed: 3, imported: 0, repeating: 0, ledger: 0, other: 0 });
    expect(view.months[1]!.sources).toEqual({ typed: 0, imported: 1, repeating: 0, ledger: 1, other: 0 });
    expect(view.months[3]!.sources).toMatchObject({ typed: 2, ledger: 1 });
    // The 3 month average is the last 3 full months over 3, rounded to the cent: rent (95000 + 90000 + 90000) / 3.
    const rent = view.categories.find((row) => row.category === 'rent')!;
    expect(rent).toMatchObject({ totalCents: 275000, averageCents: 91667 });
    expect(rent.sources).toMatchObject({ typed: 2, ledger: 1 });
    expect(view.averageMonths).toEqual([month(1), month(2), month(3)]);
    expect(view.totalCents).toBe(100501 + 130000 + 98000);
    expect(view.averageCents).toBe(Math.round((100501 + 130000 + 98000) / 3));
    expect(view.hasCompanyCosts).toBe(true);
    expect(view.ledgerConnected).toBe(false);
    expect(view.moneyHidden).toBe(false);
  });

  it('covers a whole month exactly as the company bridge does', async () => {
    const view = await domain.getOverhead(owner, { today });
    const two = view.months[2]!;
    const bridge = await domain.getCompanyBridge(owner, { from: month(2), to: endOfMonth(month(2)) });
    expect(two).toMatchObject({
      hasCompanyCosts: bridge.hasCompanyCosts,
      companyCostCents: bridge.companyCostCents,
      overheadAbsorbedCents: bridge.overheadAbsorbedCents,
      overheadGapCents: bridge.overheadGapCents,
      indirectCents: bridge.indirectCents,
      directHours: bridge.directHours,
      indirectHours: bridge.indirectHours,
    });
    // 20 hours on jobs at $5.00 of overhead and 4 hours not on a job at $5.00: $120.00 covered.
    expect(two).toMatchObject({
      companyCostCents: 100501,
      overheadAbsorbedCents: 12000,
      overheadGapCents: 88501,
      directHours: '20.00',
      indirectHours: '4.00',
      indirectCents: 10000,
    });
    // A month with no company costs shows no gap, like the bridge.
    const four = view.months[4]!;
    const empty = await domain.getCompanyBridge(owner, { from: month(4), to: endOfMonth(month(4)) });
    expect(four).toMatchObject({
      hasCompanyCosts: false,
      overheadGapCents: null,
      companyCostCents: empty.companyCostCents,
      overheadAbsorbedCents: empty.overheadAbsorbedCents,
    });
  });

  it('suggests an overhead per hour from the last 3 full months and shows the one in use', async () => {
    const view = await domain.getOverhead(owner, { today });
    expect(view.overheadPerHour).toMatchObject({
      currentCents: 500,
      className: 'Packer',
      source: 'class',
      basisDirectHours: '20.00',
    });
    // Company costs of the 3 months over 20 direct hours.
    const cost = view.overheadPerHour.basisCompanyCostCents!;
    expect(cost).toBe(100501 + 130000 + 98000);
    expect(view.overheadPerHour.suggestedCents).toBe(Math.round((cost * 100) / 2000));
  });

  it('flags a month and category with a typed cost and a Ledger cost', async () => {
    const view = await domain.getOverhead(owner, { today });
    expect(view.duplicates).toEqual([
      {
        month: month(3),
        category: 'insurance',
        typedCents: 20000,
        ledgerCents: 20000,
        typedRows: 1,
        ledgerRows: 1,
      },
    ]);
  });

  it('hides money from a reader who may not see it', async () => {
    const view = await domain.getOverhead(viewer, { today });
    expect(view.moneyHidden).toBe(true);
    expect(view.totalCents).toBeNull();
    expect(view.months[2]!.cells.rent).toEqual({ cents: null, rows: 1 });
    expect(view.months[2]!.overheadGapCents).toBeNull();
    expect(view.overheadPerHour.suggestedCents).toBeNull();
    expect(view.duplicates[0]).toMatchObject({ typedCents: null, ledgerCents: null });
  });
});

describe.skipIf(!ready)('repeating company costs (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  const refsOf = async (
    id: string,
  ): Promise<{ ref: string; date: string; cents: string; deleted: boolean }[]> =>
    org.query(
      `select source_ref as ref, to_char(cost_date, 'YYYY-MM-DD') as date, amount_cents::text as cents, deleted_at is not null as deleted
         from pulse.cost_entries where org_id = $1 and source = 'system' and source_ref like $2 order by cost_date`,
      [org.orgId, `repeat:${id}:%`],
    );

  beforeAll(async () => {
    fake.ledger = false;
    org = await createTestOrg('pulse-repeat');
    owner = await org.member('owner', 'Rae Repeat');
    await domain.listSites(owner);
    // Four months back is closed.
    await org.query(
      `insert into pulse.periods (org_id, period_month, status, closed_at) values ($1, $2::date, 'closed', now())`,
      [org.orgId, month(4)],
    );
  }, 120_000);

  afterAll(async () => {
    fake.ledger = false;
    if (org) await org.destroy();
  }, 60_000);

  it('checks what it is given', async () => {
    await expect(
      domain.saveRecurringCost(owner, { category: 'freight', amountCents: 100, startsOn: month(0) }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      domain.saveRecurringCost(owner, { category: 'rent', amountCents: 0, startsOn: month(0) }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      domain.saveRecurringCost(owner, {
        category: 'rent',
        amountCents: 100,
        dayOfMonth: 31,
        startsOn: month(0),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      domain.saveRecurringCost(owner, {
        category: 'rent',
        amountCents: 100,
        startsOn: month(0),
        endsOn: month(1),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('makes one row a month, catches up past months, skips a closed month and runs once', async () => {
    const insurance = await domain.saveRecurringCost(owner, {
      category: 'insurance',
      amountCents: 12000,
      vendor: 'Acme Mutual',
      dayOfMonth: 1,
      startsOn: month(5),
    });
    expect(insurance).toMatchObject({ active: true, lastMadeMonth: null, nextRunDate: month(5) });
    const first = await domain.runDueRecurringCosts(owner, today);
    // Five months back to this month is six months; four months back is closed.
    expect(first).toEqual({
      made: 5,
      skippedClosed: 1,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: false,
    });
    const second = await domain.runDueRecurringCosts(owner, today);
    expect(second).toEqual({
      made: 0,
      skippedClosed: 1,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: false,
    });
    const made = await refsOf(insurance.id);
    expect(made.map((row) => row.date)).toEqual([month(5), month(3), month(2), month(1), month(0)]);
    expect(made.every((row) => row.cents === '12000' && !row.deleted)).toBe(true);
    // The rows are company costs, so the Overhead page counts them as repeating.
    const view = await domain.getOverhead(owner, { today });
    expect(view.months[0]!.cells.insurance).toEqual({ cents: 12000, rows: 1 });
    expect(view.months[0]!.sources.repeating).toBe(1);
    expect(view.recurring.find((row) => row.id === insurance.id)).toMatchObject({ lastMadeMonth: month(0) });
  });

  it('never makes a row dated after today', async () => {
    const pinned = day(1, '10');
    const utilities = await domain.saveRecurringCost(owner, {
      category: 'utilities',
      amountCents: 4000,
      dayOfMonth: 28,
      startsOn: month(3),
    });
    await domain.runDueRecurringCosts(owner, pinned);
    expect((await refsOf(utilities.id)).map((row) => row.date)).toEqual([day(3, '28'), day(2, '28')]);
    // The last day of the month when no day is set.
    const salary = await domain.saveRecurringCost(owner, {
      category: 'salaried_staff',
      amountCents: 500000,
      dayOfMonth: null,
      startsOn: month(2),
    });
    await domain.runDueRecurringCosts(owner, pinned);
    expect((await refsOf(salary.id)).map((row) => row.date)).toEqual([endOfMonth(month(2))]);
  });

  it('does not bring back a month whose row was deleted, and stops while paused', async () => {
    const rent = await domain.saveRecurringCost(owner, {
      category: 'rent',
      amountCents: 150000,
      dayOfMonth: 1,
      startsOn: month(1),
    });
    await domain.runDueRecurringCosts(owner, today);
    const [row] = await org.query<{ id: string }>(
      `select id from pulse.cost_entries where org_id = $1 and source_ref = $2`,
      [org.orgId, `repeat:${rent.id}:${month(1).slice(0, 7)}`],
    );
    await domain.deleteCost(owner, row!.id);
    await domain.runDueRecurringCosts(owner, today);
    expect((await refsOf(rent.id)).map((r) => [r.date, r.deleted])).toEqual([
      [month(1), true],
      [month(0), false],
    ]);
    const paused = await domain.setRecurringCostActive(owner, { id: rent.id, active: false });
    expect(paused).toMatchObject({ active: false, nextRunDate: null });
  });

  it('catches up at most 12 months in one run', async () => {
    await expect(
      domain.saveRecurringCost(owner, {
        category: 'equipment',
        amountCents: 2500,
        dayOfMonth: 2,
        startsOn: month(15),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    // One saved before that limit, or by a script: its start is 15 months back.
    const equipment = await domain.saveRecurringCost(owner, {
      category: 'equipment',
      amountCents: 2500,
      dayOfMonth: 2,
      startsOn: month(12),
    });
    await org.query(`update pulse.recurring_costs set starts_on = $2::date where id = $1`, [
      equipment.id,
      month(15),
    ]);
    await domain.runDueRecurringCosts(owner, day(0, '01'));
    // Months 15 back to 1 back: 15 months, less the closed one, is 14. The first run makes 12.
    expect(await refsOf(equipment.id)).toHaveLength(12);
    await domain.runDueRecurringCosts(owner, day(0, '01'));
    expect(await refsOf(equipment.id)).toHaveLength(14);
  });

  it('makes nothing at all while Ledger is connected, and refuses a new one', async () => {
    const other = await domain.saveRecurringCost(owner, {
      category: 'other',
      amountCents: 999,
      dayOfMonth: 1,
      startsOn: month(2),
    });
    fake.ledger = true;
    try {
      expect(await domain.runDueRecurringCosts(owner, today)).toEqual({
        made: 0,
        skippedClosed: 0,
        refused: 0,
        ledgerConnected: true,
        ledgerUnknown: false,
      });
      expect(await refsOf(other.id)).toEqual([]);
      await expect(
        domain.saveRecurringCost(owner, { category: 'rent', amountCents: 100, startsOn: month(0) }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect((await domain.getOverhead(owner, { today })).ledgerConnected).toBe(true);
    } finally {
      fake.ledger = false;
    }
    // The tick runs the same step. Ledger made the months while it was connected, so Pulse makes
    // none of the months before this one (F-130), and this month (the takeover month) only because
    // no Ledger cost of the same category counts in it.
    const tick = await domain.tickOrg(org.orgId);
    expect(tick?.repeatingCosts).toMatchObject({ refused: 0, ledgerConnected: false });
    expect((await refsOf(other.id)).map((row) => row.date)).toEqual([month(0)]);
  }, 120_000);
});

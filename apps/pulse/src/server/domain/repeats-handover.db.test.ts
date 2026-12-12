/**
 * F-130: a repeating cost is made once when KitStak Ledger moves between full access and view only.
 * While Ledger is at full access its recurring bills make the month and Pulse makes none. When
 * Ledger goes view only, Pulse makes only the runs dated on or after the day it took the repeating
 * costs back (`settings.repeats_pulse_since`), never a month Ledger already covered. Back at full
 * access Pulse stops again and keeps the months it made; Ledger flags its catch up drafts for those
 * months (`apps/ledger/src/server/domain/recurring-bills-pulse.db.test.ts`), so they never reach
 * Pulse unless a person approves one.
 *
 * Ledger's access is real (`core.entitlements`, a trial that ended is view only); the Ledger rows
 * Pulse counts are the cost rows its sync brings in for approved bills (`source = 'ledger'`), made
 * here the way that sync saves them. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addMonths, startOfMonth } from '@/lib/profit/calendar';
import { todayInZone, type DomainContext } from './_shared';

// A passing error in Ledger's access check (the review of #287): `failLedgerCheck.times` calls throw.
const failLedgerCheck = vi.hoisted(() => ({ times: 0 }));
// A passing error in Ledger's table check: `ledgerAvailability` never throws, it answers `reason: 'error'`.
const failLedgerTable = vi.hoisted(() => ({ times: 0 }));
vi.mock('@kitstak/ledger-bridge', async (original) => {
  const actual = await original<typeof import('@kitstak/ledger-bridge')>();
  return {
    ...actual,
    ledgerAvailability: (async (...args: Parameters<typeof actual.ledgerAvailability>) => {
      if (failLedgerTable.times > 0) {
        failLedgerTable.times -= 1;
        return { available: false, reason: 'error' };
      }
      return actual.ledgerAvailability(...args);
    }) as typeof actual.ledgerAvailability,
  };
});
vi.mock('@/server/entitlements', async (original) => {
  const actual = await original<typeof import('@/server/entitlements')>();
  return {
    ...actual,
    orgSiblingLevels: (async (...args: Parameters<typeof actual.orgSiblingLevels>) => {
      if (args[1].includes('ledger') && failLedgerCheck.times > 0) {
        failLedgerCheck.times -= 1;
        throw new Error('entitlements read timed out');
      }
      return actual.orgSiblingLevels(...args);
    }) as typeof actual.orgSiblingLevels,
  };
});

const domain = await import('./test-exports');
const ready = await databaseReady();

// Org default time zone (settings.timezone) is America/Chicago.
const today = todayInZone('America/Chicago');
const month = (back: number): string => addMonths(startOfMonth(today), -back);
const day = (back: number, dd: string): string => `${month(back).slice(0, 8)}${dd}`;

type LedgerAccess = 'full' | 'view_only';

async function setLedger(org: TestOrg, access: LedgerAccess): Promise<void> {
  await org.query(
    access === 'full'
      ? `update core.entitlements set status = 'active', source = 'manual', current_period_end = null where org_id = $1 and module = 'ledger'`
      : `update core.entitlements set status = 'trialing', source = 'trial', current_period_end = now() - interval '2 days' where org_id = $1 and module = 'ledger'`,
    [org.orgId],
  );
  clearEntitlementsCache(org.orgId);
}

async function orgWithLedger(label: string): Promise<{ org: TestOrg; owner: DomainContext }> {
  const org = await createTestOrg(label);
  const owner = await org.member('owner', 'Hana Handover');
  await org.query(
    `insert into core.entitlements (org_id, module, status, source, current_period_end)
     values ($1, 'pulse', 'active', 'manual', null), ($1, 'ledger', 'active', 'manual', null)`,
    [org.orgId],
  );
  clearEntitlementsCache(org.orgId);
  await domain.listSites(owner);
  return { org, owner };
}

/** The cost row Pulse's Ledger sync saves for an approved Ledger bill line. */
async function ledgerCost(
  owner: DomainContext,
  costDate: string,
  category: 'rent' | 'utilities',
  cents: number,
) {
  await domain.saveCost(
    { ...owner, actorKind: 'integration' },
    {
      costDate,
      category,
      amountCents: cents,
      source: 'ledger',
      sourceRef: `ledger:line:${category}-${costDate}`,
    },
  );
}

/** Live company cost rows per month for one category: `YYYY-MM-01` to the sources counted. */
async function rowsByMonth(org: TestOrg, category: string): Promise<Record<string, string[]>> {
  const found = await org.query<{ month: string; source: string }>(
    `select to_char(date_trunc('month', cost_date), 'YYYY-MM-DD') as month, source
       from pulse.cost_entries where org_id = $1 and category = $2 and deleted_at is null order by cost_date, source`,
    [org.orgId, category],
  );
  const out: Record<string, string[]> = {};
  for (const row of found) (out[row.month] ??= []).push(row.source);
  return out;
}

async function handover(org: TestOrg): Promise<{ madeBy: string | null; since: string | null }> {
  const [row] = await org.query<{ made_by: string | null; since: string | null }>(
    `select repeats_made_by as made_by, to_char(repeats_pulse_since, 'YYYY-MM-DD') as since from pulse.settings where org_id = $1`,
    [org.orgId],
  );
  return { madeBy: row?.made_by ?? null, since: row?.since ?? null };
}

describe.skipIf(!ready)('F-130: Ledger full, then view only, then full again (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let rentId = '';
  const RENT = 150000;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    ({ org, owner } = await orgWithLedger('pulse-f130-both'));
    // Rent was set up in Pulse while Ledger was not at full access (Pulse refuses it otherwise).
    await setLedger(org, 'view_only');
    rentId = (
      await domain.saveRecurringCost(owner, {
        category: 'rent',
        amountCents: RENT,
        vendor: 'Harbor Properties',
        dayOfMonth: 1,
        startsOn: month(6),
      })
    ).id;
    await setLedger(org, 'full');
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (org) {
      clearEntitlementsCache(org.orgId);
      await org.destroy();
    }
  }, 60_000);

  it('makes nothing while Ledger is at full access: Ledger makes the months', async () => {
    for (const back of [6, 5, 4]) {
      expect(await domain.runDueRecurringCosts(owner, day(back, '15'))).toMatchObject({
        made: 0,
        ledgerConnected: true,
      });
    }
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    // Ledger's recurring bill made and a person approved rent for 6 to 3 months back (the 1st, at full access).
    for (const back of [6, 5, 4, 3]) await ledgerCost(owner, day(back, '01'), 'rent', RENT);
  });

  it('into view only: Pulse makes only the runs from the day it took them back', async () => {
    await setLedger(org, 'view_only');
    // The trial ends on the 10th, 3 months back: that month's run on the 1st was Ledger's.
    expect(await domain.runDueRecurringCosts(owner, day(3, '10'))).toEqual({
      made: 0,
      skippedClosed: 0,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: false,
    });
    expect(await handover(org)).toEqual({ madeBy: 'pulse', since: day(3, '10') });
    // The page shows the next run Pulse really makes, not the months Ledger covered.
    const listed = (await domain.listRecurringCosts(owner, { today: day(3, '10') })).find(
      (row) => row.id === rentId,
    );
    expect(listed?.nextRunDate).toBe(day(2, '01'));
    expect(await domain.runDueRecurringCosts(owner, day(2, '05'))).toMatchObject({ made: 1 });
    expect(await domain.runDueRecurringCosts(owner, day(1, '05'))).toMatchObject({ made: 1 });
    // Idempotent: the same day again, and every tick of the span again, makes nothing and keeps the day.
    for (const at of [day(1, '05'), day(2, '05'), day(3, '10')])
      expect(await domain.runDueRecurringCosts(owner, at)).toMatchObject({ made: 0 });
    expect(await handover(org)).toEqual({ madeBy: 'pulse', since: day(3, '10') });
  });

  it('back to full access: Pulse stops and keeps the months it made', async () => {
    await setLedger(org, 'full');
    expect(await domain.runDueRecurringCosts(owner, day(1, '20'))).toMatchObject({
      made: 0,
      ledgerConnected: true,
    });
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: day(3, '10') });
    // Ledger's catch up drafts for 2 and 1 months back are flagged and wait for a person (not
    // counted in Pulse). This month's run is Ledger's again, approved.
    await ledgerCost(owner, day(0, '01'), 'rent', RENT);
    expect(await domain.runDueRecurringCosts(owner, today)).toMatchObject({ made: 0 });
  });

  it('counts each month exactly once in Pulse profit, whichever app made it', async () => {
    const byMonth = await rowsByMonth(org, 'rent');
    expect(byMonth).toEqual({
      [month(6)]: ['ledger'],
      [month(5)]: ['ledger'],
      [month(4)]: ['ledger'],
      [month(3)]: ['ledger'],
      [month(2)]: ['system'],
      [month(1)]: ['system'],
      [month(0)]: ['ledger'],
    });
    const view = await domain.getOverhead(owner, { today });
    for (const back of [6, 5, 4, 3, 2, 1, 0]) {
      const one = view.months.find((row) => row.month === month(back))!;
      expect(one.cells.rent).toEqual({ cents: RENT, rows: 1 });
      // The month's company cost in profit (the company days rollup) holds the rent once.
      expect(one.companyCostCents).toBe(RENT);
    }
    expect(view.duplicates.filter((row) => row.category === 'rent')).toEqual([]);
  });
});

describe.skipIf(!ready)('F-130: a repeating cost added while Ledger is view only (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    ({ org, owner } = await orgWithLedger('pulse-f130-inside'));
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (org) {
      clearEntitlementsCache(org.orgId);
      await org.destroy();
    }
  }, 60_000);

  it('records who makes them even before any repeating cost exists', async () => {
    expect(await handover(org)).toEqual({ madeBy: null, since: null });
    expect(await domain.runDueRecurringCosts(owner, day(4, '15'))).toMatchObject({ made: 0 });
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    // Ledger made utilities for 5 to 3 months back.
    for (const back of [5, 4, 3]) await ledgerCost(owner, day(back, '01'), 'utilities', 4000);
    await setLedger(org, 'view_only');
    expect(await domain.runDueRecurringCosts(owner, day(3, '10'))).toMatchObject({ made: 0 });
    expect(await handover(org)).toEqual({ madeBy: 'pulse', since: day(3, '10') });
  });

  it('starts a cost whose first month is inside the view only time on its own day, and one from before it at the hand over', async () => {
    const insurance = await domain.saveRecurringCost(owner, {
      category: 'insurance',
      amountCents: 30000,
      dayOfMonth: 15,
      startsOn: day(2, '15'),
    });
    expect(insurance.nextRunDate).toBe(day(2, '15'));
    // Typed with a first month before Ledger stopped: the months Ledger covered are not made again.
    const utilities = await domain.saveRecurringCost(owner, {
      category: 'utilities',
      amountCents: 4000,
      dayOfMonth: 1,
      startsOn: month(5),
    });
    expect(utilities.nextRunDate).toBe(day(2, '01'));
    const first = await domain.runDueRecurringCosts(owner, today);
    const insuranceThisMonth = day(0, '15') <= today;
    expect(first).toMatchObject({ made: 3 + 2 + (insuranceThisMonth ? 1 : 0), refused: 0 });
    expect(await domain.runDueRecurringCosts(owner, today)).toMatchObject({ made: 0 });
    expect(await rowsByMonth(org, 'utilities')).toEqual({
      [month(5)]: ['ledger'],
      [month(4)]: ['ledger'],
      [month(3)]: ['ledger'],
      [month(2)]: ['system'],
      [month(1)]: ['system'],
      [month(0)]: ['system'],
    });
    expect(Object.keys(await rowsByMonth(org, 'insurance'))).toEqual([
      month(2),
      month(1),
      ...(insuranceThisMonth ? [month(0)] : []),
    ]);
    const view = await domain.getOverhead(owner, { today });
    for (const back of [5, 4, 3, 2, 1, 0])
      expect(view.months.find((row) => row.month === month(back))!.cells.utilities).toEqual({
        cents: 4000,
        rows: 1,
      });
  });
});

describe.skipIf(!ready)('F-130: a passing error in the Ledger check records nothing (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    ({ org, owner } = await orgWithLedger('pulse-f130-unknown'));
    await setLedger(org, 'view_only');
    await domain.saveRecurringCost(owner, {
      category: 'rent',
      amountCents: 150000,
      dayOfMonth: 1,
      startsOn: month(3),
    });
    await setLedger(org, 'full');
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    failLedgerCheck.times = 0;
    failLedgerTable.times = 0;
    if (org) {
      clearEntitlementsCache(org.orgId);
      await org.destroy();
    }
  }, 60_000);

  it('makes no cost and keeps Ledger as the maker when the check fails, then goes on as usual', async () => {
    expect(await domain.runDueRecurringCosts(owner, day(1, '05'))).toMatchObject({
      made: 0,
      ledgerConnected: true,
    });
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });

    failLedgerCheck.times = 1;
    expect(await domain.runDueRecurringCosts(owner, day(1, '10'))).toEqual({
      made: 0,
      skippedClosed: 0,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: true,
    });
    expect(failLedgerCheck.times).toBe(0);
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    expect(await rowsByMonth(org, 'rent')).toEqual({});

    // The table check failing reads the same way: not known, so nothing is recorded or made.
    failLedgerTable.times = 1;
    expect(await domain.runDueRecurringCosts(owner, day(1, '12'))).toEqual({
      made: 0,
      skippedClosed: 0,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: true,
    });
    expect(failLedgerTable.times).toBe(0);
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    expect(await rowsByMonth(org, 'rent')).toEqual({});

    // The next healthy tick at full access: still Ledger's, nothing made.
    expect(await domain.runDueRecurringCosts(owner, day(1, '15'))).toMatchObject({
      made: 0,
      ledgerConnected: true,
      ledgerUnknown: false,
    });
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    expect(await rowsByMonth(org, 'rent')).toEqual({});

    // A real move to view only still hands over on that day.
    await setLedger(org, 'view_only');
    expect(await domain.runDueRecurringCosts(owner, today)).toMatchObject({
      ledgerUnknown: false,
      refused: 0,
    });
    expect(await handover(org)).toEqual({ madeBy: 'pulse', since: today });
    // This month is the takeover month, and no Ledger rent counts in it, so Pulse makes it.
    expect(Object.keys(await rowsByMonth(org, 'rent'))).toEqual([month(0)]);
  });
});

describe.skipIf(!ready)('F-130: the takeover month is decided by what counts in it (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    ({ org, owner } = await orgWithLedger('pulse-f130-takeover'));
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (org) {
      clearEntitlementsCache(org.orgId);
      await org.destroy();
    }
  }, 60_000);

  it('counts the takeover month once, whichever run day comes first', async () => {
    // Ledger at full access makes the months: rent on the 1st, utilities on the 15th.
    expect(await domain.runDueRecurringCosts(owner, day(2, '05'))).toMatchObject({ made: 0 });
    expect(await handover(org)).toEqual({ madeBy: 'ledger', since: null });
    for (const back of [4, 3, 2]) await ledgerCost(owner, day(back, '01'), 'rent', 150000);
    for (const back of [4, 3]) await ledgerCost(owner, day(back, '15'), 'utilities', 4000);
    // View only from the 10th, 2 months back: Ledger made that month's rent (the 1st) but not its utilities (the 15th).
    await setLedger(org, 'view_only');
    expect(await domain.runDueRecurringCosts(owner, day(2, '10'))).toMatchObject({ made: 0 });
    expect(await handover(org)).toEqual({ madeBy: 'pulse', since: day(2, '10') });
    // Pulse's own: rent on the 28th, utilities on the 1st, both from before Ledger stopped.
    await domain.saveRecurringCost(owner, {
      category: 'rent',
      amountCents: 150000,
      dayOfMonth: 28,
      startsOn: month(4),
    });
    await domain.saveRecurringCost(owner, {
      category: 'utilities',
      amountCents: 4000,
      dayOfMonth: 1,
      startsOn: month(4),
    });

    await domain.runDueRecurringCosts(owner, today);
    expect(await domain.runDueRecurringCosts(owner, today)).toMatchObject({ made: 0, refused: 0 });
    const rentThisMonth = day(0, '28') <= today;
    // Rent: Ledger counted the takeover month (its run on the 1st), so Pulse's run on the 28th is left out.
    expect(await rowsByMonth(org, 'rent')).toEqual({
      [month(4)]: ['ledger'],
      [month(3)]: ['ledger'],
      [month(2)]: ['ledger'],
      [month(1)]: ['system'],
      ...(rentThisMonth ? { [month(0)]: ['system'] } : {}),
    });
    // Utilities: Ledger's run on the 15th never came, so Pulse makes the takeover month (dated the 1st).
    expect(await rowsByMonth(org, 'utilities')).toEqual({
      [month(4)]: ['ledger'],
      [month(3)]: ['ledger'],
      [month(2)]: ['system'],
      [month(1)]: ['system'],
      [month(0)]: ['system'],
    });
    const view = await domain.getOverhead(owner, { today });
    expect(view.repeatsPulseSince).toBe(day(2, '10'));
    for (const back of [4, 3, 2, 1]) {
      const one = view.months.find((row) => row.month === month(back))!;
      expect(one.cells.rent).toEqual({ cents: 150000, rows: 1 });
      expect(one.cells.utilities).toEqual({ cents: 4000, rows: 1 });
    }
    expect(view.duplicates.filter((row) => row.category === 'rent' || row.category === 'utilities')).toEqual(
      [],
    );
  });
});

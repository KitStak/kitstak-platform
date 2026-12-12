/**
 * F-130 deploy order: Vercel deploys Pulse on merge, while its migrations run by hand. Until
 * `0023_repeats_handover.sql` runs, `pulse.settings` has no `repeats_made_by` or
 * `repeats_pulse_since`. Pulse must work as it did before the hand over: the settings read behind
 * every page, the Overhead page and the tick, which makes repeating costs from each one's first month
 * and records nothing.
 *
 * Each case drops the two columns inside one transaction that is always rolled back (a dry run unit of
 * work, which every `db` call in its scope joins), so no other test ever sees the table without them.
 * Runs as the table owner (the guard role may not alter a table). Skipped when no database answers.
 */
process.env.PULSE_DB_GUARD = '0';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { addMonths, startOfMonth } from '@/lib/profit/calendar';
import { todayInZone, type DomainContext } from './_shared';

const domain = await import('./test-exports');
const { db, getDb } = await import('@/server/db');
const { withOrg } = await import('@/server/db/scope');
const { runUnitOfWork } = await import('@/server/db/unit-of-work');
const ready = await databaseReady();

// Org default time zone (settings.timezone) is America/Chicago.
const today = todayInZone('America/Chicago');
const month = (back: number): string => addMonths(startOfMonth(today), -back);

/** Runs `work` with the two 0023 columns gone, then rolls everything back. */
async function withoutHandoverColumns<T>(orgId: string, work: () => Promise<T>): Promise<T> {
  return withOrg(orgId, () =>
    runUnitOfWork(
      getDb(),
      async () => {
        await db.execute(
          sql`ALTER TABLE pulse.settings DROP COLUMN repeats_made_by, DROP COLUMN repeats_pulse_since`,
        );
        return work();
      },
      { dryRun: true, beforeCommit: async () => {} },
    ),
  );
}

async function columnsThere(org: TestOrg): Promise<number> {
  const [row] = await org.query<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'pulse' and table_name = 'settings' and column_name in ('repeats_made_by', 'repeats_pulse_since')`,
  );
  return row?.n ?? 0;
}

describe.skipIf(!ready)('F-130: Pulse before migration 0023 runs (database)', () => {
  let org: TestOrg;
  let owner: DomainContext;

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('pulse-f130-before-0023');
    owner = await org.member('owner', 'Bea Before');
    // Pulse only: Ledger is locked, so Pulse makes its own repeating costs.
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end) values ($1, 'pulse', 'active', 'manual', null)`,
      [org.orgId],
    );
    clearEntitlementsCache(org.orgId);
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (org) {
      clearEntitlementsCache(org.orgId);
      await org.destroy();
    }
  }, 60_000);

  it('reads settings, shows Overhead and makes repeating costs as before the hand over', async () => {
    const seen = await withoutHandoverColumns(org.orgId, async () => {
      // The first settings read makes the row (insert and returning), as on a page.
      const settings = await domain.getSettings(owner);
      const saved = await domain.saveRecurringCost(owner, {
        category: 'rent',
        amountCents: 150000,
        dayOfMonth: 1,
        startsOn: month(2),
      });
      const first = await domain.runDueRecurringCosts(owner, today);
      const second = await domain.runDueRecurringCosts(owner, today);
      const view = await domain.getOverhead(owner, { today });
      const made = await db.execute(
        sql`select to_char(cost_date, 'YYYY-MM-DD') as day from pulse.cost_entries
             where org_id = ${org.orgId} and source = 'system' and deleted_at is null order by cost_date`,
      );
      return {
        settings,
        saved,
        first,
        second,
        view,
        days: made.rows.map((row) => (row as { day: string }).day),
      };
    });
    expect(seen.settings.timezone).toBe('America/Chicago');
    expect(seen.saved.nextRunDate).toBe(month(2));
    // Every month from the cost's first month, as on main.
    expect(seen.first).toEqual({
      made: 3,
      skippedClosed: 0,
      refused: 0,
      ledgerConnected: false,
      ledgerUnknown: false,
    });
    expect(seen.second).toMatchObject({ made: 0 });
    expect(seen.days).toEqual([month(2), month(1), month(0)]);
    expect(seen.view.repeatsPulseSince).toBeNull();
    expect(seen.view.ledgerConnected).toBe(false);
    expect(seen.view.recurring).toHaveLength(1);
    // Rolled back: the columns are back and nothing stayed.
    expect(await columnsThere(org)).toBe(2);
    expect(await org.query(`select 1 from pulse.cost_entries where org_id = $1`, [org.orgId])).toEqual([]);
  });

  it('makes nothing while Ledger is at full access, as before', async () => {
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end) values ($1, 'ledger', 'active', 'manual', null)`,
      [org.orgId],
    );
    clearEntitlementsCache(org.orgId);
    const seen = await withoutHandoverColumns(org.orgId, async () => {
      await domain.getSettings(owner);
      await db.execute(
        sql`insert into pulse.recurring_costs (org_id, category, amount_cents, day_of_month, starts_on)
            values (${org.orgId}, 'rent', 150000, 1, ${month(2)}::date)`,
      );
      return domain.runDueRecurringCosts(owner, today);
    });
    expect(seen).toEqual({
      made: 0,
      skippedClosed: 0,
      refused: 0,
      ledgerConnected: true,
      ledgerUnknown: false,
    });
    expect(await columnsThere(org)).toBe(2);
  });
});

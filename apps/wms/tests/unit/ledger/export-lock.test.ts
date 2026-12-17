/**
 * F-125: Export to accounting locks the bill row (`FOR UPDATE`) before it asks Ledger whether it holds
 * the bill, so a Ledger draft or send that holds the bill (`FOR SHARE`) cannot slip in between the
 * question and the export: one of the two waits for the other. The test database is one in-process
 * Postgres, so the test cannot run two sessions; instead the bridge read is stood in for and, at the
 * moment WMS asks Ledger, it checks in `pg_locks` that this transaction holds the row lock mode on
 * `billing_reports` (`RowShareLock`, taken only by `SELECT ... FOR UPDATE` or `FOR SHARE`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import {
  approveReports,
  calculateContracts,
  exportReportsToIntegration,
} from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import type { BridgeExecutor } from '@kitstak/ledger-bridge';
import { createWorld, type World } from '../foundation/domain/fixtures';
import { setupEventOutbox, dropEventOutbox } from './event-outbox';

const seen = vi.hoisted(() => ({ locked: [] as boolean[] }));

vi.mock('@kitstak/ledger-bridge', async (importOriginal) => {
  const real = await importOriginal<typeof import('@kitstak/ledger-bridge')>();
  return {
    ...real,
    ledgerAvailability: async () => ({ available: true }),
    wmsBillsInLedger: async (db: BridgeExecutor) => {
      const rows = real.rowsOf<{ locked: boolean }>(
        await db.execute(
          sql`select exists (select 1 from pg_locks where pid = pg_backend_pid() and locktype = 'relation'
                and relation = to_regclass('billing_reports') and mode = 'RowShareLock') as locked`,
        ),
      );
      seen.locked.push(rows[0]?.locked === true);
      return { available: true, held: {} };
    },
  };
});

const NOW = new Date('2026-11-06T12:00:00.000Z');

describe('Export to accounting locks the bill before it asks Ledger (F-125)', () => {
  let w: World;
  let auth: AuthContext;
  const actor = () => ({ userId: w.userId, source: 'Web' });

  beforeEach(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    seen.locked = [];
    w = await createWorld();
    await setupEventOutbox(w.t.pg);
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await dropEventOutbox(w.t.pg);
    await w.close();
  });

  it('holds the bill row lock while it asks Ledger, for every bill', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const contract = await createContract(
        w.db,
        auth,
        actor(),
        contractSchema.parse({
          name: `Lock ${i}`,
          clientId: w.clientId,
          warehouseId: w.warehouseId,
          calcStartDate: '2026-10-01',
          frequency: 'Monthly',
        }),
      );
      await createFee(
        w.db,
        auth,
        actor(),
        contract.id,
        feeSchema.parse({
          ...FEE_DEFAULTS,
          name: 'Account',
          operationType: 'Recurring',
          feeBy: 'Recurring',
          chargeBy: 'Recurring',
          tiers: [{ fromQty: 1, toQty: null, rate: 50 }],
        }),
      );
      const report = (
        await calculateContracts(w.db, auth, actor(), { ids: [contract.id], mode: 'lastClosed' }, NOW)
      ).reports[0]!;
      expect((await approveReports(w.db, auth, actor(), [report.reportId], { now: NOW })).failed).toEqual([]);
      ids.push(report.reportId);
    }
    const result = await exportReportsToIntegration(w.db, auth, actor(), ids);
    expect(result.succeeded).toHaveLength(2);
    expect(seen.locked).toEqual([true, true]);
  });
});

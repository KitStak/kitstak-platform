/**
 * Fix list F-14 (P1, 3PL Billing > Calculate dialog): recalculating a draft keeps its bill number,
 * as the dialog says, even when the period end moved (a "period to date" bill run again on a later
 * day, or a custom range with a new end). Before, each such run canceled the draft and issued a new
 * number, so canceled drafts piled up in the list.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { calculateContracts } from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { createWorld, type World } from '../foundation/domain/fixtures';

describe('F-14: recalculating a draft keeps its bill number', () => {
  let w: World;
  let auth: AuthContext;
  const actor = () => ({ userId: w.userId, source: 'Web' });
  beforeEach(async () => {
    w = await createWorld();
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
  afterEach(() => w.close());

  const contract = async () => {
    const c = await createContract(
      w.db,
      auth,
      actor(),
      contractSchema.parse({
        name: 'Glow',
        clientId: w.clientId,
        warehouseId: w.warehouseId,
        calcStartDate: '2026-11-01',
        frequency: 'Monthly',
      }),
    );
    await createFee(
      w.db,
      auth,
      actor(),
      c.id,
      feeSchema.parse({
        ...FEE_DEFAULTS,
        name: 'Account',
        operationType: 'Recurring',
        feeBy: 'Recurring',
        chargeBy: 'Recurring',
        tiers: [{ fromQty: 1, toQty: null, rate: 50 }],
      }),
    );
    return c;
  };
  const bills = async () => await w.db.select().from(schema.billingReports);

  it('keeps the number when "current period to date" is run again on later days', async () => {
    const c = await contract();
    const run = async (day: string, replaceDrafts = true) =>
      await calculateContracts(
        w.db,
        auth,
        actor(),
        { ids: [c.id], mode: 'current', replaceDrafts },
        new Date(`${day}T15:00:00.000Z`),
      );
    const first = (await run('2026-12-02', false)).reports[0]!;
    const numbers = [first.billNumber];
    for (const day of ['2026-12-03', '2026-12-04', '2026-12-05']) {
      const out = await run(day);
      expect(out.failed).toEqual([]);
      const r = out.reports[0]!;
      expect(r.reportId).toBe(first.reportId);
      expect(r.replaced).toEqual([]);
      numbers.push(r.billNumber);
    }
    expect(new Set(numbers)).toEqual(new Set([first.billNumber]));
    const all = await bills();
    // No canceled drafts left behind: one bill, now covering Dec 1 to Dec 5.
    expect(all).toHaveLength(1);
    expect(all[0]!.billStatus).toBe('Draft');
    expect(all[0]!.periodStart.slice(0, 10)).toBe('2026-12-01');
    expect(all[0]!.periodEnd.slice(0, 10)).toBe('2026-12-05');
  });

  it('keeps the number when a custom range is recalculated with a new end', async () => {
    const c = await contract();
    const now = new Date('2026-12-20T15:00:00.000Z');
    const calc = async (end: string, replaceDrafts = true) =>
      (
        await calculateContracts(
          w.db,
          auth,
          actor(),
          { ids: [c.id], mode: 'custom', start: '2026-12-01', end, replaceDrafts },
          now,
        )
      ).reports[0]!;
    const a = await calc('2026-12-10', false);
    const b = await calc('2026-12-15');
    expect(b.reportId).toBe(a.reportId);
    expect(b.billNumber).toBe(a.billNumber);
    expect((await bills()).filter((x) => x.billStatus === 'Canceled')).toEqual([]);
  });
});

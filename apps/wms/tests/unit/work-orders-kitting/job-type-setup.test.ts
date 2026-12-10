/**
 * Picking a "with picking" work order in a warehouse with no Work Order job type (BNT1 had none).
 * The error names the warehouse and says where to set one up, instead of a dead end.
 */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { createWorkOrder } from '@/server/repositories/work-orders';
import { allocateWorkOrderWith } from '@/server/repositories/work-orders-commands';
import { runPicking } from '@/server/repositories/work-orders-ops';
import { createKitWorld, stock, woInput, type KitWorld } from './kit-world';

let w: KitWorld;
beforeEach(async () => {
  w = await createKitWorld();
  await stock(w, w.productId, 30);
  await stock(w, w.product2Id, 12);
  await w.db.update(schema.jobTypes).set({ isActive: false }).where(eq(schema.jobTypes.id, w.woJobTypeId));
});
afterEach(() => w.close());

const picking = () =>
  woInput(w, { code: 'KS-TEST-WO-NOJT', type: 'Work Order with Picking', components: [] });

const SETUP = 'No active Work Order job type in warehouse MLT1. Add one in Settings › Job types';

describe('work order picking without a Work Order job type', () => {
  it('names the warehouse and the Job types page', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, picking());
    let err: { code?: string; message?: string; details?: Record<string, unknown> } = {};
    try {
      await allocateWorkOrderWith(w.db, w.wctx, wo.id);
    } catch (e) {
      err = e as typeof err;
    }
    expect(err.code).toBe('VALIDATION');
    expect(err.message).toContain(SETUP);
    expect(err.details).toMatchObject({ setupHref: '/settings/job-types' });
  });

  it('shows the same message in the picking preview', async () => {
    const wo = await createWorkOrder(w.db, w.wctx, picking());
    const res = await runPicking(w.db, w.wctx, { ids: [wo.id], dryRun: true });
    expect(res.outcomes[0]?.outcome).toBe('failed');
    expect(res.outcomes[0]?.message).toContain(SETUP);
    expect(res.jobTypes).toEqual([]);
  });
});

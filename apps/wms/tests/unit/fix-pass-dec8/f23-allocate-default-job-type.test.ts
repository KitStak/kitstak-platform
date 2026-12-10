/**
 * F-23: a standalone Allocate (orders list, Warehouse ops) that reserves stock without creating a
 * picking job, and a default ecommerce picking job type so a new warehouse can pick orders without
 * the job type wizard (created with the warehouse, and by tenant migration 0018 for existing ones).
 */
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eligibility } from '@/components/orders/bulk/order-eligibility';
import { allocationSummary } from '@/components/orders/orders-client';
import { WAREHOUSE_DEFAULTS, warehouseSchema } from '@/lib/grid-defs/facility/warehouses';
import type { AuthContext } from '@/server/auth/context';
import * as schema from '@/server/db/schema';
import {
  DEFAULT_PICKING_JOB_TYPE,
  defaultPickingSettings,
  ensureDefaultPickingJobType,
} from '@/server/domain/default-job-types';
import { createJobsFromOrders } from '@/server/domain/jobs';
import { ledger } from '@/server/domain/ledger';
import { createOrder } from '@/server/domain/orders';
import { runAllocation } from '@/server/repositories/platform-ops';
import { createWarehouse } from '@/server/repositories/warehouses';
import {
  DEFAULT_PICKING_SETTINGS_SQL_JSON,
  migrateTenantSchema,
  TENANT_MIGRATIONS,
} from '@/server/tenancy/migrations';
import { createWorld, orderInput, type World } from '../foundation/domain/fixtures';

let w: World;
let auth: AuthContext;
const actor = () => ({ userId: w.userId, source: 'Web' });

beforeEach(async () => {
  w = await createWorld();
  const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
  auth = {
    scope,
    viewScope: scope,
    permissions: new Set<string>(['fulfillment.shipment_orders.picking_job_operations']),
    restrictions: [],
    user: { id: w.userId, role: 'admin' },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
});
afterEach(() => w.close());

const pickingTypes = async (warehouseId: string) =>
  await w.db
    .select()
    .from(schema.jobTypes)
    .where(and(eq(schema.jobTypes.warehouseId, warehouseId), eq(schema.jobTypes.operationType, 'Picking')));

const statusOf = async (id: string) =>
  (await w.db.select().from(schema.shipmentOrders).where(eq(schema.shipmentOrders.id, id)).limit(1))[0];

describe('F-23 standalone Allocate', () => {
  it('allocates Open orders without a picking job and marks short ones Shortage', async () => {
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 5,
    });
    const ok = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 3 }]));
    const short = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 4 }]));
    const res = await runAllocation(w.db, auth, w.ctx, {
      action: 'allocate',
      orderIds: [ok.id, short.id],
      warehouseId: w.warehouseId,
      mode: 'full',
    });
    expect(res).toMatchObject({ allocated: [ok.id], shortage: [short.id], failed: [] });
    expect(await statusOf(ok.id)).toMatchObject({ status: 'Ready to Pick', jobId: null });
    expect(await statusOf(short.id)).toMatchObject({ status: 'Shortage', jobId: null });
    expect(await w.db.select().from(schema.jobs)).toHaveLength(0);
  });

  it('is offered for Open and Shortage orders without a job', () => {
    const row = (status: string, jobId: string | null = null) => ({ status, jobId }) as never;
    expect(eligibility.allocate([row('Open')])).toBeNull();
    expect(eligibility.allocate([row('Shortage')])).toBeNull();
    expect(eligibility.allocate([row('Ready to Pick')])).toMatch(/Only Open or Shortage/);
    expect(eligibility.allocate([row('Open', 'job-1')])).toMatch(/Only Open or Shortage/);
  });

  it('says what happened, including orders short of stock', () => {
    const codes = new Map([
      ['a', 'SO1'],
      ['b', 'SO2'],
    ]);
    expect(allocationSummary({ allocated: ['a'], shortage: [], failed: [] }, codes)).toEqual({
      tone: 'success',
      title: 'Orders allocated',
      body: '1 order allocated and ready to pick.',
    });
    expect(allocationSummary({ allocated: ['a'], shortage: ['b'], failed: [] }, codes)).toMatchObject({
      tone: 'warning',
      body: '1 order allocated and ready to pick. 1 order short of stock and marked Shortage. The reason is on each order.',
    });
    expect(
      allocationSummary({ allocated: [], shortage: [], failed: [{ id: 'b', message: 'Blocked' }] }, codes),
    ).toMatchObject({
      tone: 'error',
      title: 'Nothing allocated',
      body: expect.stringContaining('SO2: Blocked'),
    });
  });
});

describe('F-23 default ecommerce picking job type', () => {
  const whInput = () =>
    warehouseSchema.parse({
      ...WAREHOUSE_DEFAULTS,
      code: 'NEW1',
      name: 'New warehouse',
      prefix: 'n1',
      addressLine: '1 Test Rd',
      postalCode: '38118',
      city: 'Memphis',
      state: 'TN',
      contactName: 'Dana Ortiz',
      contactPhone: '901-555-0142',
    });

  it('a new warehouse gets ECOM-PICK, and orders can get a picking job with it', async () => {
    const { id } = await createWarehouse(w.db, auth, actor(), whInput());
    const types = await pickingTypes(id);
    expect(types.map((t) => [t.code, t.isActive, t.description])).toEqual([
      ['ECOM-PICK', true, 'Ecommerce picking (default)'],
    ]);
    expect(types[0]?.settings).toEqual(defaultPickingSettings());
  });

  it('is idempotent and leaves a warehouse with its own picking job type alone', async () => {
    // The world warehouse already has MULTI (Picking).
    expect(await ensureDefaultPickingJobType(w.db, w.ctx, w.warehouseId)).toBeNull();
    expect((await pickingTypes(w.warehouseId)).map((t) => t.code)).toEqual(['MULTI']);
    await w.db.delete(schema.jobTypes).where(eq(schema.jobTypes.warehouseId, w.warehouseId));
    expect(await ensureDefaultPickingJobType(w.db, w.ctx, w.warehouseId)).not.toBeNull();
    expect(await ensureDefaultPickingJobType(w.db, w.ctx, w.warehouseId)).toBeNull();
    const types = await pickingTypes(w.warehouseId);
    expect(types.map((t) => t.code)).toEqual([DEFAULT_PICKING_JOB_TYPE.code]);
    // The default type picks an order end to end.
    await ledger.add(w.db, w.ctx, {
      warehouseId: w.warehouseId,
      clientId: w.clientId,
      productId: w.productId,
      locationId: w.loc.storageA,
      qty: 5,
    });
    const o = await createOrder(w.db, w.ctx, orderInput(w, [{ productId: w.productId, quantity: 2 }]));
    const res = await createJobsFromOrders(w.db, w.ctx, { orderIds: [o.id], jobTypeId: types[0]?.id ?? '' });
    expect(res.failed).toEqual([]);
    expect(res.jobIds).toHaveLength(1);
  });

  it('tenant migration 0018 adds it once to existing warehouses without a picking job type', async () => {
    const migration = TENANT_MIGRATIONS.find((m) => m.name === '0018_default_picking_job_type');
    expect(migration).toBeDefined();
    expect(JSON.parse(DEFAULT_PICKING_SETTINGS_SQL_JSON)).toEqual(defaultPickingSettings());
    const run = async () => {
      await w.t.pg.exec(`DELETE FROM wms.__tenant_migrations WHERE name = '0018_default_picking_job_type'`);
      return await migrateTenantSchema(w.db, 'wms', migration ? [migration] : []);
    };
    const bare = (
      await w.db
        .insert(schema.warehouses)
        .values({
          code: 'OLD2',
          name: 'Old',
          addressLine: '1 Main',
          city: 'Memphis',
          state: 'TN',
          postalCode: '38118',
          timezone: 'America/Chicago',
          mandatoryAdjustmentReason: false,
        })
        .returning()
    )[0].id;
    expect((await run()).applied).toEqual(['0018_default_picking_job_type']);
    await run();
    const added = await pickingTypes(bare);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ code: 'ECOM-PICK', template: 'Custom', isActive: true, version: 1 });
    expect(added[0]?.settings).toEqual(defaultPickingSettings());
    expect(added[0]?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // The world warehouse keeps only its own picking job type.
    expect((await pickingTypes(w.warehouseId)).map((t) => t.code)).toEqual(['MULTI']);
  });
});

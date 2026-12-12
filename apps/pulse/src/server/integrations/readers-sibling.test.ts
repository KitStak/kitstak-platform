/**
 * Shared sibling lookups keep the strict `write` use (CR-4, F-127): the link dialog, a job made
 * from a deal, the syncs and the task pickers read a view only CRM, WMS or Projects as absent, so
 * nothing is linked or pulled from it. Display passes `read` and still reads a view only app.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: 'read_only' as 'full' | 'read_only' | 'locked', reads: 0 }));

vi.mock('server-only', () => ({}));
vi.mock('@/server/env', () => ({
  appUrls: () => ({ crm: 'https://crm.test', wms: 'https://wms.test', projects: 'https://projects.test' }),
}));
vi.mock('@/server/db', () => ({ db: { execute: async () => ({ rows: [] }) } }));
vi.mock('./detect', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  const on = (use: 'read' | 'write') => siblingLevel(mocks.access, use) !== 'off';
  return {
    integrationAvailability: async (_ctx: unknown, use: 'read' | 'write' = 'write') => ({
      crm: on(use),
      wms: on(use),
      projects: on(use),
      readOnly: { crm: false, wms: false, projects: false },
    }),
    wmsSchemaFor: async (_ctx: unknown, use: 'read' | 'write' = 'write') =>
      on(use) ? 'wms_11111111111141118111111111111111' : null,
    tableExists: async () => true,
    wmsTableExists: async () => true,
    siblingDb: {
      execute: async () => {
        mocks.reads += 1;
        return { rows: [] };
      },
    },
  };
});

const { getDeals, getAccounts } = await import('./crm');
const { listWorkOrders, listRecentShipments } = await import('./wms');
const { getProjects, tasksOfProjects } = await import('./projects');
const { resolveRecords, searchRecords } = await import('./records');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111', orgSlug: 'acme' } as Parameters<
  typeof getDeals
>[0];
const ID = '33333333-3333-4333-8333-333333333333';

describe('shared sibling lookups by use', () => {
  beforeEach(() => {
    mocks.access = 'read_only';
    mocks.reads = 0;
  });

  it('a view only CRM gives no deal or account to a write path, and is read for display', async () => {
    expect(await getDeals(ctx, [ID])).toEqual([]);
    expect(await getAccounts(ctx, [ID])).toEqual([]);
    expect(mocks.reads).toBe(0);
    await getDeals(ctx, [ID], 'read');
    await getAccounts(ctx, [ID], 'read');
    expect(mocks.reads).toBeGreaterThan(0);
  });

  it('a view only WMS gives no work order or shipment to a write path, and is read for display', async () => {
    expect(await listWorkOrders(ctx, { ids: [ID] })).toEqual([]);
    expect(await listRecentShipments(ctx, ID)).toBeNull();
    expect(mocks.reads).toBe(0);
    await listWorkOrders(ctx, { ids: [ID], use: 'read' });
    expect(await listRecentShipments(ctx, ID, 20, 'read')).not.toBeNull();
    expect(mocks.reads).toBeGreaterThan(0);
  });

  it('a view only Projects gives no project or task to a picker, and is read for display', async () => {
    expect(await getProjects(ctx, [ID])).toEqual([]);
    expect(await tasksOfProjects(ctx, [ID])).toEqual([]);
    expect(await tasksOfProjects(ctx, [ID], [], { include: 'all' })).toEqual([]);
    expect(mocks.reads).toBe(0);
    await getProjects(ctx, [ID], 'read');
    await tasksOfProjects(ctx, [ID], [], { use: 'read' });
    expect(mocks.reads).toBeGreaterThan(0);
  });

  it('a full sibling answers the write paths', async () => {
    mocks.access = 'full';
    await getDeals(ctx, [ID]);
    await listWorkOrders(ctx, { ids: [ID] });
    await tasksOfProjects(ctx, [ID]);
    expect(mocks.reads).toBeGreaterThanOrEqual(3);
  });
});

describe('linked record chips and the link dialog', () => {
  beforeEach(() => {
    mocks.access = 'read_only';
    mocks.reads = 0;
  });

  it('chips read a view only app: a missing record is gone, not offline', async () => {
    const live = await resolveRecords(ctx, [
      { type: 'crm_deal', id: ID },
      { type: 'wms_work_order', id: ID },
      { type: 'pm_project', id: ID },
    ]);
    expect(live.map((record) => record.state)).toEqual(['gone', 'gone', 'gone']);
    expect(mocks.reads).toBeGreaterThan(0);
  });

  it('chips of a locked app are offline', async () => {
    mocks.access = 'locked';
    const live = await resolveRecords(ctx, [{ type: 'crm_deal', id: ID }]);
    expect(live[0]?.state).toBe('offline');
    expect(mocks.reads).toBe(0);
  });

  it('the link dialog offers nothing from a view only app (a pick becomes a link)', async () => {
    expect(await searchRecords(ctx, 'crm_deal', 'acme')).toEqual([]);
    expect(await searchRecords(ctx, 'wms_work_order', 'acme')).toEqual([]);
    expect(await searchRecords(ctx, 'pm_project', 'acme')).toEqual([]);
    expect(mocks.reads).toBe(0);
  });
});

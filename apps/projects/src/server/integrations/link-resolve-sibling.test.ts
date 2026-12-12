/**
 * Link resolution stays at full access (CR-4, F-127): `addLink`, link refreshes and the automation
 * sweep resolve targets with the default `write` use, so a view only CRM or WMS creates no link and
 * fires no automation. Display passes `read` and still reads a view only app.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ access: 'read_only' as 'full' | 'read_only' | 'locked', reads: 0 }));

vi.mock('server-only', () => ({}));
vi.mock('@/server/env', () => ({
  env: { NEXT_PUBLIC_CRM_URL: 'https://crm.test', NEXT_PUBLIC_WMS_URL: 'https://wms.test' },
}));
vi.mock('@/server/db', () => ({
  db: {
    execute: async () => {
      mocks.reads += 1;
      return { rows: [] };
    },
  },
}));
vi.mock('./detect', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    integrationAvailability: async (_ctx: unknown, use: 'read' | 'write' = 'write') => {
      const on = siblingLevel(mocks.access, use) !== 'off';
      return { crm: on, wms: on, readOnly: { crm: false, wms: false } };
    },
    wmsSchemaFor: async (_ctx: unknown, use: 'read' | 'write' = 'write') =>
      siblingLevel(mocks.access, use) !== 'off' ? 'wms_11111111111141118111111111111111' : null,
    wmsTableExists: async () => true,
  };
});

const { getCrmItems } = await import('./crm');
const { getWmsRecords } = await import('./wms');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111', orgSlug: 'acme' } as Parameters<
  typeof getCrmItems
>[0];
const ID = '33333333-3333-4333-8333-333333333333';

describe('link target reads by use', () => {
  beforeEach(() => {
    mocks.access = 'read_only';
    mocks.reads = 0;
  });

  it('a view only CRM resolves nothing for linking, and is read for display', async () => {
    expect((await getCrmItems(ctx, [ID])).size).toBe(0);
    expect(mocks.reads).toBe(0);
    await getCrmItems(ctx, [ID], 'read');
    expect(mocks.reads).toBe(1);
  });

  it('a view only WMS resolves nothing for linking, and is read for display', async () => {
    expect((await getWmsRecords(ctx, 'wms_order', [ID])).size).toBe(0);
    expect(mocks.reads).toBe(0);
    await getWmsRecords(ctx, 'wms_order', [ID], 'read');
    expect(mocks.reads).toBe(1);
  });

  it('a full sibling resolves for linking', async () => {
    mocks.access = 'full';
    await getCrmItems(ctx, [ID]);
    await getWmsRecords(ctx, 'wms_order', [ID]);
    expect(mocks.reads).toBe(2);
  });
});

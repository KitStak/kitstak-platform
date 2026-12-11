/**
 * One sibling access rule (CR-4, F-127, AF-18): a read shows a view only CRM or WMS, read only; a
 * write (link pickers, prefill, jobs) needs full access; a locked app is off for both.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({ crm: 'full' as Access, wms: 'full' as Access }));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: { execute: async () => ({ rows: [{ exists: true }] }) } }));
vi.mock('@kitstak/db/wms-tenants', () => ({
  findWmsTenantSchema: async () => 'wms_11111111111141118111111111111111',
  isWmsSchemaName: (name: string) => /^wms(_[0-9a-f]{32})?$/.test(name),
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgSiblingLevel: async (_org: string, module: 'crm' | 'wms', use: 'read' | 'write') =>
      siblingLevel(mocks[module], use),
  };
});

const { integrationAvailability, wmsSchemaFor } = await import('./detect');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111' } as Parameters<typeof wmsSchemaFor>[0];

describe('integrationAvailability by use', () => {
  beforeEach(() => {
    mocks.crm = 'full';
    mocks.wms = 'full';
  });

  it('a full sibling is on for reads and writes, not read only', async () => {
    expect(await integrationAvailability(ctx, 'read')).toEqual({
      crm: true,
      wms: true,
      readOnly: { crm: false, wms: false },
    });
    expect(await integrationAvailability(ctx)).toEqual({
      crm: true,
      wms: true,
      readOnly: { crm: false, wms: false },
    });
  });

  it('a view only sibling shows read only for reads and is off for writes (AF-18)', async () => {
    mocks.crm = 'read_only';
    mocks.wms = 'read_only';
    expect(await integrationAvailability(ctx, 'read')).toEqual({
      crm: true,
      wms: true,
      readOnly: { crm: true, wms: true },
    });
    expect(await integrationAvailability(ctx)).toEqual({
      crm: false,
      wms: false,
      readOnly: { crm: false, wms: false },
    });
  });

  it('a locked sibling is off for both', async () => {
    mocks.crm = 'locked';
    mocks.wms = 'locked';
    expect(await integrationAvailability(ctx, 'read')).toEqual({
      crm: false,
      wms: false,
      readOnly: { crm: false, wms: false },
    });
  });
});

describe('wmsSchemaFor by use', () => {
  it('answers the schema for a view only WMS only when reading', async () => {
    mocks.wms = 'read_only';
    expect(await wmsSchemaFor(ctx, 'read')).toBe('wms_11111111111141118111111111111111');
    expect(await wmsSchemaFor(ctx)).toBeNull();
  });
});

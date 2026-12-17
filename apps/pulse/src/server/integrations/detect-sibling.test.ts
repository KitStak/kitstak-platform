/**
 * One sibling access rule in Pulse (CR-4, F-127, AF-18): a read shows a view only CRM, WMS or
 * Projects, read only; a write (link dialog, job sources, syncs, the shell) needs full access; a
 * locked app is off for both.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked';
const mocks = vi.hoisted(() => ({
  crm: 'full' as Access,
  wms: 'full' as Access,
  projects: 'full' as Access,
}));

const provider = vi.hoisted(() => ({ installed: true }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({
  db: { execute: async () => ({ rows: [{ exists: true, installed: provider.installed }] }) },
}));
vi.mock('@kitstak/db/wms-tenants', () => ({
  findWmsTenantSchema: async () => 'wms_11111111111141118111111111111111',
  isWmsSchemaName: (name: string) => /^wms(_[0-9a-f]{32})?$/.test(name),
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgSiblingLevel: async (
      _org: string,
      module: 'crm' | 'wms' | 'projects',
      use: 'read' | 'write' | 'closes_fallback',
    ) => siblingLevel(mocks[module], use),
    orgSiblingLevels: async (
      _org: string,
      modules: readonly ('crm' | 'wms' | 'projects')[],
      use: 'read' | 'write' | 'closes_fallback',
    ) => Object.fromEntries(modules.map((module) => [module, siblingLevel(mocks[module], use)])),
  };
});

const { resetAvailabilityCache } = await import('@kitstak/pm-bridge');
const { integrationAvailability, wmsSchemaFor, siblingDb } = await import('./detect');
const ctx = { orgId: '11111111-1111-4111-8111-111111111111' } as Parameters<typeof wmsSchemaFor>[0];
const SCHEMA = 'wms_11111111111141118111111111111111';

const all = (access: Access) => {
  mocks.crm = access;
  mocks.wms = access;
  mocks.projects = access;
};

describe('integrationAvailability by use', () => {
  beforeEach(() => all('full'));

  it('a full sibling is on for reads and writes, not read only', async () => {
    const on = {
      crm: true,
      wms: true,
      projects: true,
      readOnly: { crm: false, wms: false, projects: false },
    };
    expect(await integrationAvailability(ctx, 'read')).toEqual(on);
    expect(await integrationAvailability(ctx)).toEqual(on);
  });

  it('a view only sibling shows read only for reads and is off for writes (AF-18)', async () => {
    all('read_only');
    expect(await integrationAvailability(ctx, 'read')).toEqual({
      crm: true,
      wms: true,
      projects: true,
      readOnly: { crm: true, wms: true, projects: true },
    });
    expect(await integrationAvailability(ctx)).toEqual({
      crm: false,
      wms: false,
      projects: false,
      readOnly: { crm: false, wms: false, projects: false },
    });
    expect(await integrationAvailability(ctx, 'write')).toMatchObject({
      crm: false,
      wms: false,
      projects: false,
    });
  });

  it('a locked sibling is off for both', async () => {
    all('locked');
    const off = {
      crm: false,
      wms: false,
      projects: false,
      readOnly: { crm: false, wms: false, projects: false },
    };
    expect(await integrationAvailability(ctx, 'read')).toEqual(off);
    expect(await integrationAvailability(ctx)).toEqual(off);
  });

  it('each app is judged on its own access', async () => {
    mocks.crm = 'read_only';
    mocks.wms = 'locked';
    expect(await integrationAvailability(ctx, 'read')).toEqual({
      crm: true,
      wms: false,
      projects: true,
      readOnly: { crm: true, wms: false, projects: false },
    });
  });
});

describe('wmsSchemaFor by use', () => {
  beforeEach(() => all('full'));

  it('answers the schema for a view only WMS only when reading', async () => {
    mocks.wms = 'read_only';
    expect(await wmsSchemaFor(ctx, 'read')).toBe(SCHEMA);
    expect(await wmsSchemaFor(ctx)).toBeNull();
  });

  it('answers the schema at full access for both uses, and never for a locked WMS', async () => {
    expect(await wmsSchemaFor(ctx)).toBe(SCHEMA);
    mocks.wms = 'locked';
    expect(await wmsSchemaFor(ctx, 'read')).toBeNull();
  });
});

it('does not advertise Projects just because pm.projects exists', async () => {
  all('full');
  provider.installed = false;
  resetAvailabilityCache(siblingDb);
  try {
    expect((await integrationAvailability(ctx, 'read')).projects).toBe(false);
  } finally {
    provider.installed = true;
    resetAvailabilityCache(siblingDb);
  }
});

/**
 * One sibling access rule in the CRM (CR-4, F-127): `orgSiblingLevel` shows a view only sibling read
 * only for a read, needs full access for a write, and turns a locked sibling off. A failed read is
 * off, allow-all is full. `orgModuleAccess` feeds the shell: full for the switcher, not locked for
 * the panels.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked' | 'error';
const mocks = vi.hoisted(() => ({ access: {} as Record<string, Access> }));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, _org: string, module: string) => {
    const access = mocks.access[module] ?? 'locked';
    if (access === 'error') throw new Error('billing read failed');
    return access;
  },
}));
vi.mock('@/server/db', () => ({ db: {} }));

const { orgModuleAccess, orgModuleFlags, orgSiblingLevel } = await import('./entitlements');
const ORG = '11111111-1111-4111-8111-111111111111';

describe('orgSiblingLevel', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    mocks.access = {};
  });

  it('a full sibling is full for reads and writes', async () => {
    mocks.access.projects = 'full';
    expect(await orgSiblingLevel(ORG, 'projects', 'read')).toBe('full');
    expect(await orgSiblingLevel(ORG, 'projects', 'write')).toBe('full');
  });

  it('a view only sibling reads read only and allows no write (AF-18)', async () => {
    mocks.access.pulse = 'read_only';
    expect(await orgSiblingLevel(ORG, 'pulse', 'read')).toBe('read_only');
    expect(await orgSiblingLevel(ORG, 'pulse', 'write')).toBe('off');
  });

  it('a locked sibling is off for both', async () => {
    mocks.access.ledger = 'locked';
    expect(await orgSiblingLevel(ORG, 'ledger', 'read')).toBe('off');
    expect(await orgSiblingLevel(ORG, 'ledger', 'write')).toBe('off');
  });

  it('a failed read is off, so a billing hiccup only hides the integration', async () => {
    mocks.access.wms = 'error';
    expect(await orgSiblingLevel(ORG, 'wms', 'read')).toBe('off');
  });

  it('allow-all is full without a read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    mocks.access.wms = 'error';
    expect(await orgSiblingLevel(ORG, 'wms', 'write')).toBe('full');
  });
});

describe('orgModuleAccess and orgModuleFlags', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    mocks.access = { crm: 'full', wms: 'read_only', projects: 'locked', pulse: 'error' };
  });

  it('reads every module and fails closed per module', async () => {
    expect(await orgModuleAccess(ORG)).toEqual({
      crm: 'full',
      wms: 'read_only',
      projects: 'locked',
      pulse: 'locked',
      crew: 'locked',
      ledger: 'locked',
    });
  });

  it('flags only full access, so a view only app stays off in the switcher', async () => {
    expect(await orgModuleFlags(ORG)).toEqual({
      crm: true,
      wms: false,
      projects: false,
      pulse: false,
      crew: false,
      ledger: false,
    });
  });
});

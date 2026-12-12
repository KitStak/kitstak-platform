/**
 * `orgSiblingLevel` (CR-4, F-127): the level Ledger gets for one use of a sibling app. Full access
 * allows every use; view only allows reading only; locked allows nothing. A failed read is `off`,
 * and the allow-all switch answers `full` without a read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  value: 'locked' as 'full' | 'read_only' | 'locked' | 'throws',
  calls: [] as string[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string) => {
    state.calls.push(`${orgId}:${module}`);
    if (state.value === 'throws') throw new Error('database down');
    return state.value;
  },
}));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, run: () => unknown) => run() }));

const { orgSiblingLevel } = await import('./entitlements');
const ORG = '33333333-3333-4333-8333-333333333333';

describe('orgSiblingLevel', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    state.calls = [];
  });

  it('full access allows reading and writing', async () => {
    state.value = 'full';
    expect(await orgSiblingLevel(ORG, 'pulse', 'read')).toBe('full');
    expect(await orgSiblingLevel(ORG, 'pulse', 'write')).toBe('full');
    expect(state.calls).toEqual([`${ORG}:pulse`, `${ORG}:pulse`]);
  });

  it('view only reads read only, and every write is off', async () => {
    state.value = 'read_only';
    expect(await orgSiblingLevel(ORG, 'wms', 'read')).toBe('read_only');
    expect(await orgSiblingLevel(ORG, 'wms', 'write')).toBe('off');
    expect(await orgSiblingLevel(ORG, 'crew', 'closes_fallback')).toBe('off');
  });

  it('locked is off for every use', async () => {
    state.value = 'locked';
    expect(await orgSiblingLevel(ORG, 'projects', 'read')).toBe('off');
    expect(await orgSiblingLevel(ORG, 'projects', 'write')).toBe('off');
  });

  it('a failed read is off, so Ledger keeps working on its own', async () => {
    state.value = 'throws';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await orgSiblingLevel(ORG, 'crm', 'read')).toBe('off');
  });

  it('the allow-all switch answers full without reading', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    state.value = 'locked';
    expect(await orgSiblingLevel(ORG, 'pulse', 'write')).toBe('full');
    expect(state.calls).toEqual([]);
  });
});

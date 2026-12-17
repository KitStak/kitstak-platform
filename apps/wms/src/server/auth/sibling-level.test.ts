/**
 * One sibling access rule in the WMS (CR-4, F-127, AF-18): a read shows a view only CRM, Projects,
 * Pulse or Crew, read only; a write (links, tasks, pickers, prefill) needs full access; a locked
 * sibling, or an access read that fails, is off for both. The rule itself is tested in
 * `@kitstak/entitlements`; this pins the WMS wrapper and its environment posture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  access: 'full' as 'full' | 'read_only' | 'locked',
  throws: false,
  reads: 0,
}));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: vi.fn(async () => {
    mocks.reads += 1;
    if (mocks.throws) throw new Error('database down');
    return mocks.access;
  }),
}));

const { siblingAccessForOrg, wmsSiblingLevel } = await import('./entitlements');
const ORG = '11111111-1111-4111-8111-111111111111';
const db = {};

describe('wmsSiblingLevel', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.throws = false;
    mocks.reads = 0;
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('a full sibling is full for reads and writes', async () => {
    expect(await wmsSiblingLevel(db, ORG, 'crm', 'read')).toBe('full');
    expect(await wmsSiblingLevel(db, ORG, 'crm', 'write')).toBe('full');
  });

  it('a view only sibling shows read only and takes no write (AF-18)', async () => {
    mocks.access = 'read_only';
    expect(await wmsSiblingLevel(db, ORG, 'projects', 'read')).toBe('read_only');
    expect(await wmsSiblingLevel(db, ORG, 'projects', 'write')).toBe('off');
  });

  it('a locked sibling is off for both', async () => {
    mocks.access = 'locked';
    expect(await wmsSiblingLevel(db, ORG, 'pulse', 'read')).toBe('off');
    expect(await wmsSiblingLevel(db, ORG, 'pulse', 'write')).toBe('off');
  });

  it('a failed access read is locked, so nothing shows or writes', async () => {
    mocks.throws = true;
    expect(await siblingAccessForOrg(db, ORG, 'crew')).toBe('locked');
    expect(await wmsSiblingLevel(db, ORG, 'crew', 'read')).toBe('off');
  });

  it('propagates a failed check for transactional event publishers', async () => {
    mocks.throws = true;
    await expect(wmsSiblingLevel(db, ORG, 'pulse', 'read', 'wms.pulse.profit', 'throw')).rejects.toThrow(
      'database down',
    );
  });

  it('allow-all answers full with no read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    mocks.access = 'locked';
    expect(await wmsSiblingLevel(db, ORG, 'crm', 'write')).toBe('full');
    expect(mocks.reads).toBe(0);
  });
});

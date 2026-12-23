/**
 * Pins of the WMS's own access reader, `wmsAccessForOrg` (T-13): the exact read it makes on the
 * handle it is given, when the offline allow all rule answers without a read, and that the answer
 * and a failed read pass through as they are. `entitlements-plan.test.ts` pins the plan rule on a
 * database; this file pins what a move of the reader to a package could break. Only the read of
 * `@kitstak/entitlements` is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';

const read = vi.hoisted(() => ({
  answer: 'full' as 'full' | 'read_only' | 'locked',
  error: null as Error | null,
  calls: [] as unknown[][],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (...args: unknown[]) => {
    read.calls.push(args);
    if (read.error) throw read.error;
    return read.answer;
  },
}));

const { entitlementsAllowAll, wmsAccessForOrg, wmsModuleEntitledForOrg } = await import('./entitlements');

const ORG = '11111111-1111-4111-8111-111111111111';
const db = { handle: 'the one passed in' } as unknown as AppDb;

/** The gate enforced: the flag off, not production, not on Vercel. Each test changes what it needs. */
beforeEach(() => {
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('VERCEL_ENV', undefined);
  read.answer = 'full';
  read.error = null;
  read.calls = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('wmsAccessForOrg, the read it makes', () => {
  it('reads the wms module with the wms.app capability on the handle it is given', async () => {
    await wmsAccessForOrg(db, ORG);
    expect(read.calls).toHaveLength(1);
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.[0]).toBe(db);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'wms', 'wms.app']);
  });

  it('answers what the read answers: full, view only or locked', async () => {
    for (const answer of ['full', 'read_only', 'locked'] as const) {
      read.answer = answer;
      expect(await wmsAccessForOrg(db, ORG)).toBe(answer);
      expect(await wmsModuleEntitledForOrg(db, ORG)).toBe(answer === 'full');
    }
  });

  it('a failed read rejects with the same error', async () => {
    read.error = new Error('database is down');
    await expect(wmsAccessForOrg(db, ORG)).rejects.toBe(read.error);
    await expect(wmsModuleEntitledForOrg(db, ORG)).rejects.toBe(read.error);
  });
});

describe('wmsAccessForOrg, the offline allow all rule', () => {
  it('the flag on answers full without a read, asked on every call', async () => {
    read.answer = 'locked';
    expect(await wmsAccessForOrg(db, ORG)).toBe('locked');
    for (const flag of ['1', 'true', ' TRUE ']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await wmsAccessForOrg(db, ORG)).toBe('full');
    }
    expect(read.calls).toHaveLength(1);
  });

  it('the flag off, empty, unset or anything else reads', async () => {
    read.answer = 'locked';
    for (const flag of ['0', '', undefined, 'false', 'yes']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await wmsAccessForOrg(db, ORG)).toBe('locked');
    }
    expect(read.calls).toHaveLength(5);
  });

  it('in production and on Vercel the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.answer = 'read_only';
    vi.stubEnv('NODE_ENV', 'production');
    expect(await wmsAccessForOrg(db, ORG)).toBe('read_only');
    vi.stubEnv('NODE_ENV', 'test');
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await wmsAccessForOrg(db, ORG)).toBe('read_only');
    }
    expect(read.calls).toHaveLength(3);
  });
});

describe('entitlementsAllowAll, the environment it reads', () => {
  it('reads process.env, or only the environment it is given', () => {
    expect(entitlementsAllowAll()).toBe(false);
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', 'true');
    expect(entitlementsAllowAll()).toBe(true);
    expect(entitlementsAllowAll({} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});

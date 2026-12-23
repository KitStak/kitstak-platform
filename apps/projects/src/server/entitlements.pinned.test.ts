/**
 * Pins of Projects' own access reader, `orgProjectsAccess` (T-13): the exact read it makes, when
 * the offline allow all rule answers without a read, and that the answer and a failed read pass
 * through as they are. `entitlements.test.ts` and `plan-gate.characterization.test.ts` pin the
 * rule and the gate; this file pins what a move of the reader to a package could break. Only the
 * read of `@kitstak/entitlements` and the database handle are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  db: { handle: 'projects db' },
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
vi.mock('@/server/db', () => ({ db: read.db }));

const { entitlementsAllowAll, orgHasProjectsModule, orgProjectsAccess } = await import('./entitlements');

const ORG = '11111111-1111-4111-8111-111111111111';
const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;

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

describe('orgProjectsAccess, the read it makes', () => {
  it('reads the projects module with the projects.app capability on the app database handle', async () => {
    await orgProjectsAccess(ORG);
    expect(read.calls).toHaveLength(1);
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.[0]).toBe(read.db);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'projects', 'projects.app']);
  });

  it('answers what the read answers: full, view only or locked', async () => {
    for (const answer of ['full', 'read_only', 'locked'] as const) {
      read.answer = answer;
      expect(await orgProjectsAccess(ORG)).toBe(answer);
      expect(await orgHasProjectsModule(ORG)).toBe(answer === 'full');
    }
    expect(read.calls).toHaveLength(6);
  });

  it('a failed read rejects with the same error', async () => {
    read.error = new Error('database is down');
    await expect(orgProjectsAccess(ORG)).rejects.toBe(read.error);
    await expect(orgHasProjectsModule(ORG)).rejects.toBe(read.error);
  });
});

describe('orgProjectsAccess, the offline allow all rule', () => {
  it('the flag on answers full without a read, for 1, true and any case or padding', async () => {
    read.answer = 'locked';
    read.error = new Error('must not be read');
    for (const flag of ['1', 'true', ' TRUE ']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgProjectsAccess(ORG)).toBe('full');
      expect(await orgHasProjectsModule(ORG)).toBe(true);
    }
    expect(read.calls).toEqual([]);
  });

  it('the flag off, empty, unset or anything else reads', async () => {
    read.answer = 'locked';
    for (const flag of ['0', '', undefined, 'false', 'yes']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgProjectsAccess(ORG)).toBe('locked');
    }
    expect(read.calls).toHaveLength(5);
  });

  it('in production the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    read.answer = 'read_only';
    expect(await orgProjectsAccess(ORG)).toBe('read_only');
    expect(read.calls.map((call) => call.slice(1))).toEqual([[ORG, 'projects', 'projects.app']]);
  });

  it('on Vercel (preview or production) the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.answer = 'locked';
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await orgProjectsAccess(ORG)).toBe('locked');
    }
    expect(read.calls).toHaveLength(2);
  });

  it('the rule is read on every call, not when the module loads', async () => {
    read.answer = 'locked';
    expect(await orgProjectsAccess(ORG)).toBe('locked');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await orgProjectsAccess(ORG)).toBe('full');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect(await orgProjectsAccess(ORG)).toBe('locked');
    expect(read.calls).toHaveLength(2);
  });
});

describe('entitlementsAllowAll, the environment it reads', () => {
  it('with no argument reads process.env on every call', () => {
    expect(entitlementsAllowAll()).toBe(false);
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', 'true');
    expect(entitlementsAllowAll()).toBe(true);
  });

  it('with an environment reads only that one, and never NODE_ENV or VERCEL_ENV', () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(entitlementsAllowAll(env({}))).toBe(false);
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect(
      entitlementsAllowAll(
        env({ ENTITLEMENTS_DEV_ALLOW_ALL: '1', NODE_ENV: 'production', VERCEL_ENV: 'production' }),
      ),
    ).toBe(true);
  });
});

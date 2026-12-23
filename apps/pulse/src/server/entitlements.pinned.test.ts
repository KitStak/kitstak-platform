/**
 * Pins of Pulse's own access reader, `orgPulseAccess`, and `orgModuleAccess` under it (T-13): the
 * exact read each makes, that the read runs inside `asSystem` with its reason and the org, when
 * the offline allow all rule answers without a read or a scope, and that the answer and a failed
 * read pass through as they are. `entitlements.test.ts` and `plan-gate.characterization.test.ts`
 * pin the rule and the gate; this file pins what a move of the reader to a package could break.
 * Only the read of `@kitstak/entitlements`, the database handle and the scope are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  db: { handle: 'pulse db' },
  answer: 'full' as 'full' | 'read_only' | 'locked',
  error: null as Error | null,
  calls: [] as unknown[][],
  /** Every `asSystem` call: its arguments, without the function. */
  scopes: [] as unknown[][],
  scopeError: null as Error | null,
  /** How many `asSystem` calls were open when each read ran. */
  depthAtRead: [] as number[],
  depth: 0,
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (...args: unknown[]) => {
    read.calls.push(args);
    read.depthAtRead.push(read.depth);
    if (read.error) throw read.error;
    return read.answer;
  },
}));
vi.mock('@/server/db', () => ({ db: read.db }));
vi.mock('@/server/db/scope', () => ({
  asSystem: async (reason: unknown, run: () => unknown, ...rest: unknown[]) => {
    read.scopes.push([reason, ...rest]);
    if (read.scopeError) throw read.scopeError;
    read.depth += 1;
    try {
      return await run();
    } finally {
      read.depth -= 1;
    }
  },
}));

const { entitlementsAllowAll, orgHasPulseModule, orgModuleAccess, orgPulseAccess } =
  await import('./entitlements');

const ORG = '11111111-1111-4111-8111-111111111111';
const REASON = 'entitlement check (core.entitlements)';
const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;

/** The gate enforced: the flag off, not production, not on Vercel. Each test changes what it needs. */
beforeEach(() => {
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('VERCEL_ENV', undefined);
  read.answer = 'full';
  read.error = null;
  read.calls = [];
  read.scopes = [];
  read.scopeError = null;
  read.depthAtRead = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('orgPulseAccess, the read it makes', () => {
  it('reads the pulse module with the pulse.app capability on the app database handle', async () => {
    await orgPulseAccess(ORG);
    expect(read.calls).toHaveLength(1);
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.[0]).toBe(read.db);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'pulse', 'pulse.app']);
  });

  it('runs the read inside one asSystem scope, with the reason and the org', async () => {
    await orgPulseAccess(ORG);
    expect(read.scopes).toEqual([[REASON, ORG]]);
    expect(read.depthAtRead).toEqual([1]);
  });

  it('answers what the read answers: full, view only or locked', async () => {
    for (const answer of ['full', 'read_only', 'locked'] as const) {
      read.answer = answer;
      expect(await orgPulseAccess(ORG)).toBe(answer);
      expect(await orgHasPulseModule(ORG)).toBe(answer === 'full');
    }
    expect(read.calls).toHaveLength(6);
  });

  it('a failed read rejects with the same error', async () => {
    read.error = new Error('database is down');
    await expect(orgPulseAccess(ORG)).rejects.toBe(read.error);
    await expect(orgHasPulseModule(ORG)).rejects.toBe(read.error);
  });

  it('a scope that fails to open rejects with the same error, and nothing is read', async () => {
    read.scopeError = new Error('no scope');
    await expect(orgPulseAccess(ORG)).rejects.toBe(read.scopeError);
    expect(read.calls).toEqual([]);
  });
});

describe('orgPulseAccess, the offline allow all rule', () => {
  it('the flag on answers full without a read or a scope, for 1, true and any case or padding', async () => {
    read.answer = 'locked';
    read.error = new Error('must not be read');
    for (const flag of ['1', 'true', ' TRUE ']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgPulseAccess(ORG)).toBe('full');
      expect(await orgHasPulseModule(ORG)).toBe(true);
    }
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
  });

  it('the flag off, empty, unset or anything else reads', async () => {
    read.answer = 'locked';
    for (const flag of ['0', '', undefined, 'false', 'yes']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgPulseAccess(ORG)).toBe('locked');
    }
    expect(read.calls).toHaveLength(5);
  });

  it('in production the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    read.answer = 'read_only';
    expect(await orgPulseAccess(ORG)).toBe('read_only');
    expect(read.calls.map((call) => call.slice(1))).toEqual([[ORG, 'pulse', 'pulse.app']]);
    expect(read.scopes).toEqual([[REASON, ORG]]);
  });

  it('on Vercel (preview or production) the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.answer = 'locked';
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await orgPulseAccess(ORG)).toBe('locked');
    }
    expect(read.calls).toHaveLength(2);
  });

  it('the rule is read on every call, not when the module loads', async () => {
    read.answer = 'locked';
    expect(await orgPulseAccess(ORG)).toBe('locked');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await orgPulseAccess(ORG)).toBe('full');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect(await orgPulseAccess(ORG)).toBe('locked');
    expect(read.calls).toHaveLength(2);
  });
});

describe('orgModuleAccess, any module by the same rule', () => {
  it('passes the module and the capability on as given, inside the same scope', async () => {
    read.answer = 'read_only';
    expect(await orgModuleAccess(ORG, 'crew', 'pulse.crew.hours')).toBe('read_only');
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.[0]).toBe(read.db);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'crew', 'pulse.crew.hours']);
    expect(read.scopes).toEqual([[REASON, ORG]]);
    expect(read.depthAtRead).toEqual([1]);
  });

  it('with no capability reads the module with none (it does not add the app capability)', async () => {
    await orgModuleAccess(ORG, 'ledger');
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'ledger', undefined]);
  });

  it('a failed read rejects with the same error', async () => {
    read.error = new Error('database is down');
    await expect(orgModuleAccess(ORG, 'wms', 'pulse.wms.jobs')).rejects.toBe(read.error);
  });

  it('the flag on answers full without a read; in production and on Vercel it reads', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.answer = 'locked';
    expect(await orgModuleAccess(ORG, 'wms')).toBe('full');
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
    vi.stubEnv('NODE_ENV', 'production');
    expect(await orgModuleAccess(ORG, 'wms')).toBe('locked');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(await orgModuleAccess(ORG, 'wms')).toBe('locked');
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

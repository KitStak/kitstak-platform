/**
 * Pins of Ledger's own access reader, `orgLedgerAccess` (T-13): the exact read it makes, that the
 * read runs inside `asSystem` with its reason and the org, the allow all rule with its split (the
 * flag comes from the `env` argument, production and Vercel from `process.env`), the org with no
 * id (locked, but only after the allow all rule), and that the answer and a failed read pass
 * through as they are. `entitlements.test.ts` and `plan-gate.characterization.test.ts` pin the
 * rule and the gate; this file pins what a move of the reader to a package could break. Only the
 * read of `@kitstak/entitlements`, the database handle and the scope are replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  db: { handle: 'ledger db' },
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

const { entitlementsAllowAll, orgLedgerAccess } = await import('./entitlements');

const ORG = '11111111-1111-4111-8111-111111111111';
const org = { id: ORG };
const REASON = 'entitlement check (core.entitlements)';
const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;
const ON = env({ ENTITLEMENTS_DEV_ALLOW_ALL: '1' });
const OFF = env({ ENTITLEMENTS_DEV_ALLOW_ALL: '0' });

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

describe('orgLedgerAccess, the read it makes', () => {
  it('reads the ledger module with the ledger.app capability on the app database handle', async () => {
    await orgLedgerAccess(org);
    expect(read.calls).toHaveLength(1);
    expect(read.calls[0]).toHaveLength(4);
    expect(read.calls[0]?.[0]).toBe(read.db);
    expect(read.calls[0]?.slice(1)).toEqual([ORG, 'ledger', 'ledger.app']);
  });

  it('runs the read inside one asSystem scope, with the reason and the org id', async () => {
    await orgLedgerAccess(org);
    expect(read.scopes).toEqual([[REASON, ORG]]);
    expect(read.depthAtRead).toEqual([1]);
  });

  it('answers what the read answers: full, view only or locked', async () => {
    for (const answer of ['full', 'read_only', 'locked'] as const) {
      read.answer = answer;
      expect(await orgLedgerAccess(org)).toBe(answer);
      expect(await orgLedgerAccess(org, OFF)).toBe(answer);
    }
    expect(read.calls).toHaveLength(6);
  });

  it('a failed read rejects with the same error', async () => {
    read.error = new Error('database is down');
    await expect(orgLedgerAccess(org)).rejects.toBe(read.error);
    await expect(orgLedgerAccess(org, OFF)).rejects.toBe(read.error);
  });

  it('a scope that fails to open rejects with the same error, and nothing is read', async () => {
    read.scopeError = new Error('no scope');
    await expect(orgLedgerAccess(org)).rejects.toBe(read.scopeError);
    expect(read.calls).toEqual([]);
  });
});

describe('orgLedgerAccess, the allow all rule with no env argument (process.env)', () => {
  it('the flag on answers full without a read or a scope, for 1, true and any case or padding', async () => {
    read.answer = 'locked';
    read.error = new Error('must not be read');
    for (const flag of ['1', 'true', ' TRUE ']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgLedgerAccess(org)).toBe('full');
    }
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
  });

  it('the flag off, empty, unset or anything else reads', async () => {
    read.answer = 'locked';
    for (const flag of ['0', '', undefined, 'false', 'yes']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await orgLedgerAccess(org)).toBe('locked');
    }
    expect(read.calls).toHaveLength(5);
  });

  it('in production the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    read.answer = 'read_only';
    expect(await orgLedgerAccess(org)).toBe('read_only');
    expect(read.calls.map((call) => call.slice(1))).toEqual([[ORG, 'ledger', 'ledger.app']]);
    expect(read.scopes).toEqual([[REASON, ORG]]);
  });

  it('on Vercel (preview or production) the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.answer = 'locked';
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await orgLedgerAccess(org)).toBe('locked');
    }
    expect(read.calls).toHaveLength(2);
  });

  it('the rule is read on every call, not when the module loads', async () => {
    read.answer = 'locked';
    expect(await orgLedgerAccess(org)).toBe('locked');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await orgLedgerAccess(org)).toBe('full');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect(await orgLedgerAccess(org)).toBe('locked');
    expect(read.calls).toHaveLength(2);
  });
});

describe('orgLedgerAccess, the allow all rule with an env argument', () => {
  it('takes the flag from the argument only: process.env does not open or close it', async () => {
    read.answer = 'locked';
    expect(await orgLedgerAccess(org, ON)).toBe('full');
    expect(read.calls).toEqual([]);
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await orgLedgerAccess(org, OFF)).toBe('locked');
    expect(await orgLedgerAccess(org, env({}))).toBe('locked');
    expect(read.calls).toHaveLength(2);
  });

  it('does not take production or Vercel from the argument: the flag still answers full', async () => {
    read.answer = 'locked';
    read.error = new Error('must not be read');
    const extras: Record<string, string>[] = [
      { NODE_ENV: 'production' },
      { VERCEL_ENV: 'preview' },
      { NODE_ENV: 'production', VERCEL_ENV: 'production' },
    ];
    for (const extra of extras)
      expect(await orgLedgerAccess(org, env({ ENTITLEMENTS_DEV_ALLOW_ALL: 'true', ...extra }))).toBe('full');
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
  });

  it('takes production from process.env: the flag in the argument then does not skip the read', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    read.answer = 'read_only';
    expect(await orgLedgerAccess(org, ON)).toBe('read_only');
    expect(await orgLedgerAccess(org, env({ ENTITLEMENTS_DEV_ALLOW_ALL: '1', NODE_ENV: 'test' }))).toBe(
      'read_only',
    );
    expect(read.calls).toHaveLength(2);
  });

  it('takes Vercel from process.env: the flag in the argument then does not skip the read', async () => {
    read.answer = 'locked';
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await orgLedgerAccess(org, ON)).toBe('locked');
    }
    expect(read.calls).toHaveLength(2);
    expect(read.scopes).toEqual([
      [REASON, ORG],
      [REASON, ORG],
    ]);
  });
});

describe('orgLedgerAccess, an org with no id', () => {
  const missing = [{ id: null }, { id: undefined }, { id: '' }] as const;

  it('is locked without a read or a scope when the gate is enforced', async () => {
    read.answer = 'full';
    for (const nobody of missing) {
      expect(await orgLedgerAccess(nobody)).toBe('locked');
      expect(await orgLedgerAccess(nobody, OFF)).toBe('locked');
    }
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
  });

  it('is asked after the allow all rule: with the flag on it answers full', async () => {
    for (const nobody of missing) expect(await orgLedgerAccess(nobody, ON)).toBe('full');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    for (const nobody of missing) expect(await orgLedgerAccess(nobody)).toBe('full');
    expect(read.calls).toEqual([]);
  });

  it('is locked again where the flag does not count: production and Vercel', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const nobody of missing) expect(await orgLedgerAccess(nobody, ON)).toBe('locked');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('VERCEL_ENV', 'preview');
    for (const nobody of missing) expect(await orgLedgerAccess(nobody, ON)).toBe('locked');
    expect(read.calls).toEqual([]);
    expect(read.scopes).toEqual([]);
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
    for (const value of [' TRUE ', 'true', '1'])
      expect(entitlementsAllowAll(env({ ENTITLEMENTS_DEV_ALLOW_ALL: value }))).toBe(true);
    for (const value of ['', '0', 'false', 'yes'])
      expect(entitlementsAllowAll(env({ ENTITLEMENTS_DEV_ALLOW_ALL: value }))).toBe(false);
  });
});

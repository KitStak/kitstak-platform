/**
 * `createModuleAccessReader`, the own access reader every app binds (T-13). Each app's behavior is
 * pinned in its `entitlements.pinned.test.ts`; this file pins the factory's parameters. The other
 * two readers of `app-readers.ts` are pinned in `plan-gate.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModuleAccessReader } from './app-readers';
import type { ModuleAccess } from './read';

const failure = new Error('database is down');

/** The gate enforced: the flag off, not production, not on Vercel. Each test changes what it needs. */
beforeEach(() => {
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('VERCEL_ENV', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createModuleAccessReader, the read', () => {
  it('answers what the read answers, and hands it the arguments as they are', async () => {
    const read = vi.fn(
      async (_orgId: string, _module: string, _capability?: string): Promise<ModuleAccess> => 'read_only',
    );
    const access = createModuleAccessReader({ read });
    expect(await access('org-1', 'pulse', 'pulse.app')).toBe('read_only');
    expect(await access('org-1', 'crew')).toBe('read_only');
    expect(await access('org-1', 'crew', undefined)).toBe('read_only');
    expect(read.mock.calls).toEqual([
      ['org-1', 'pulse', 'pulse.app'],
      ['org-1', 'crew'],
      ['org-1', 'crew', undefined],
    ]);
  });

  it('passes each level through', async () => {
    for (const level of ['full', 'read_only', 'locked'] as const) {
      const access = createModuleAccessReader({ read: async (_orgId: string) => level });
      expect(await access('org-1')).toBe(level);
    }
  });

  it('a failed read rejects with the same error, also when the read throws before it awaits', async () => {
    const rejecting = createModuleAccessReader({
      read: async (_orgId: string): Promise<ModuleAccess> => {
        throw failure;
      },
    });
    await expect(rejecting('org-1')).rejects.toBe(failure);
    const throwing = createModuleAccessReader({
      read: (_orgId: string): Promise<ModuleAccess> => {
        throw failure;
      },
    });
    const pending = throwing('org-1');
    await expect(pending).rejects.toBe(failure);
  });

  it('reads nothing when the reader is made', () => {
    const read = vi.fn(async (_orgId: string): Promise<ModuleAccess> => 'full');
    const bypass = vi.fn(() => false);
    createModuleAccessReader({ read, bypass });
    expect(read).not.toHaveBeenCalled();
    expect(bypass).not.toHaveBeenCalled();
  });
});

describe('createModuleAccessReader, the default bypass (offline allow all on process.env)', () => {
  const read = vi.fn(async (_orgId: string): Promise<ModuleAccess> => 'locked');
  const access = createModuleAccessReader({ read });
  beforeEach(() => {
    read.mockClear();
  });

  it('the flag on answers full without a read, for 1, true and any case or padding', async () => {
    for (const flag of ['1', 'true', ' TRUE ']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await access('org-1')).toBe('full');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('the flag off, empty, unset or anything else reads', async () => {
    for (const flag of ['0', '', undefined, 'false', 'yes']) {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', flag);
      expect(await access('org-1')).toBe('locked');
    }
    expect(read).toHaveBeenCalledTimes(5);
  });

  it('in production and on Vercel the flag does not skip the read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    expect(await access('org-1')).toBe('locked');
    vi.stubEnv('NODE_ENV', 'test');
    for (const target of ['preview', 'production']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect(await access('org-1')).toBe('locked');
    }
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('is asked on every call, not when the reader is made', async () => {
    expect(await access('org-1')).toBe('locked');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await access('org-1')).toBe('full');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    expect(await access('org-1')).toBe('locked');
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("createModuleAccessReader, an app's own bypass", () => {
  type Org = { readonly id: string | null };

  it('replaces the default rule: it alone decides, with the arguments as they are', async () => {
    const read = vi.fn(async (_org: Org): Promise<ModuleAccess> => 'locked');
    const bypass = vi.fn((_org: Org, env: NodeJS.ProcessEnv) => env.ENTITLEMENTS_DEV_ALLOW_ALL === '1');
    const access = createModuleAccessReader<[org: Org, env: NodeJS.ProcessEnv]>({ read, bypass });
    const org = { id: 'org-1' };
    const on = { ENTITLEMENTS_DEV_ALLOW_ALL: '1' } as unknown as NodeJS.ProcessEnv;
    const off = {} as unknown as NodeJS.ProcessEnv;

    // The default rule would answer full here; the app's bypass says no, so the read runs.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    expect(await access(org, off)).toBe('locked');
    expect(read.mock.calls).toEqual([[org, off]]);

    // The default rule would read here (production); the app's bypass says yes, so nothing is read.
    vi.stubEnv('NODE_ENV', 'production');
    expect(await access(org, on)).toBe('full');
    expect(read).toHaveBeenCalledTimes(1);
    expect(bypass.mock.calls).toEqual([
      [org, off],
      [org, on],
    ]);
  });

  it('runs before the read, so a rule inside the read (an org with no id) comes after it', async () => {
    const read = async (org: Org): Promise<ModuleAccess> => (org.id ? 'read_only' : 'locked');
    let open = true;
    const access = createModuleAccessReader({ read, bypass: () => open });
    expect(await access({ id: null })).toBe('full');
    open = false;
    expect(await access({ id: null })).toBe('locked');
    expect(await access({ id: 'org-1' })).toBe('read_only');
  });

  it('a bypass that throws rejects with the same error, and nothing is read', async () => {
    const read = vi.fn(async (_orgId: string): Promise<ModuleAccess> => 'full');
    const access = createModuleAccessReader({
      read,
      bypass: () => {
        throw failure;
      },
    });
    await expect(access('org-1')).rejects.toBe(failure);
    expect(read).not.toHaveBeenCalled();
  });
});

/**
 * The shared plan gate and the readers the apps bind (T-13, TD-05). Each app's own behavior is
 * pinned in its `plan-gate.characterization.test.ts`; this file pins the factory's parameters.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModuleFlagsReader, createSiblingLevelReader } from './app-readers';
import { PLAN_READ_ONLY_CODE, PLAN_READ_ONLY_MESSAGE, createPlanGate, planLockedMessage } from './plan-gate';
import type { ModuleAccess } from './read';

class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const gateAt = (access: ModuleAccess | Error) =>
  createPlanGate({
    appName: 'Crew',
    lockedCode: 'NOT_ENTITLED',
    access: async (_org: { readonly id: string }) => {
      if (access instanceof Error) throw access;
      return access;
    },
    refuse: (code, message) => new AppError(code, message),
  });

const org = { id: 'org-1' };
const OPEN = { crm: true, wms: true, projects: true, pulse: true, crew: true, ledger: true };
const LOCKED = { crm: false, wms: false, projects: false, pulse: false, crew: false, ledger: false };

function enforce(): void {
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
}
function offline(): void {
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
  vi.stubEnv('VERCEL_ENV', undefined);
  vi.stubEnv('NODE_ENV', 'test');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createPlanGate', () => {
  it('full access passes reads and writes', async () => {
    const gate = gateAt('full');
    await expect(gate.assertPlanAllows(org, { write: false })).resolves.toBeUndefined();
    await expect(gate.assertPlanAllows(org, { write: true })).resolves.toBeUndefined();
  });

  it('view only passes reads and refuses writes with the one sentence and plan.read_only', async () => {
    const gate = gateAt('read_only');
    await expect(gate.assertPlanAllows(org, { write: false })).resolves.toBeUndefined();
    await expect(gate.assertPlanAllows(org, { write: true })).rejects.toMatchObject({
      code: PLAN_READ_ONLY_CODE,
      message: PLAN_READ_ONLY_MESSAGE,
    });
    expect(PLAN_READ_ONLY_CODE).toBe('plan.read_only');
  });

  it("locked refuses reads and writes with the app's locked code and its name in the sentence", async () => {
    const gate = gateAt('locked');
    for (const write of [false, true]) {
      const error: unknown = await gate.assertPlanAllows(org, { write }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({
        code: 'NOT_ENTITLED',
        message: 'Crew is not in your plan yet. Add it in the Portal to use it.',
      });
    }
    expect(gate.PLAN_LOCKED_MESSAGE).toBe(planLockedMessage('Crew'));
    expect(gate.PLAN_READ_ONLY_MESSAGE).toBe(PLAN_READ_ONLY_MESSAGE);
  });

  it('a failed access read is thrown on unchanged, for reads and writes', async () => {
    const failure = new Error('database is down');
    const gate = gateAt(failure);
    await expect(gate.assertPlanAllows(org, { write: false })).rejects.toBe(failure);
    await expect(gate.assertPlanAllows(org, { write: true })).rejects.toBe(failure);
  });
});

describe('createModuleFlagsReader', () => {
  const failure = new Error('database is down');
  const failing = async (): Promise<never> => {
    throw failure;
  };

  it('answers what the read says', async () => {
    enforce();
    const flags = { ...LOCKED, crew: true };
    const read = createModuleFlagsReader({ onReadFailure: 'throw', read: async () => flags });
    expect(await read('org-1')).toEqual(flags);
  });

  it("onReadFailure 'locked' answers every app locked and reports the error", async () => {
    enforce();
    const onError = vi.fn();
    const read = createModuleFlagsReader({ onReadFailure: 'locked', read: failing, onError });
    expect(await read('org-1')).toEqual(LOCKED);
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it("onReadFailure 'throw' throws the error on unchanged", async () => {
    enforce();
    const onError = vi.fn();
    const read = createModuleFlagsReader({ onReadFailure: 'throw', read: failing, onError });
    await expect(read('org-1')).rejects.toBe(failure);
    expect(onError).not.toHaveBeenCalled();
  });

  it('offline allow all answers every app open without a read', async () => {
    offline();
    const read = createModuleFlagsReader({ onReadFailure: 'throw', read: failing });
    expect(await read('org-1')).toEqual(OPEN);
  });

  it('allow all on a hosted environment still reads', async () => {
    offline();
    vi.stubEnv('VERCEL_ENV', 'preview');
    const read = createModuleFlagsReader({ onReadFailure: 'locked', read: failing });
    expect(await read('org-1')).toEqual(LOCKED);
  });
});

describe('createSiblingLevelReader', () => {
  const failure = new Error('database is down');

  it('applies the sibling rule to the access the app read, with its capability', async () => {
    enforce();
    const access = vi.fn(async (): Promise<ModuleAccess> => 'read_only');
    const read = createSiblingLevelReader({ onReadFailure: 'throw', access });
    expect(await read('org-1', 'wms', 'read', 'crew.sites.from_wms')).toBe('read_only');
    expect(await read('org-1', 'wms', 'write')).toBe('off');
    expect(access.mock.calls).toEqual([
      ['org-1', 'wms', 'crew.sites.from_wms'],
      ['org-1', 'wms', undefined],
    ]);
  });

  it("onReadFailure 'off' hides the integration and reports the error; 'throw' throws it on", async () => {
    enforce();
    const access = async (): Promise<never> => {
      throw failure;
    };
    const onError = vi.fn();
    const soft = createSiblingLevelReader({ onReadFailure: 'off', access, onError });
    expect(await soft('org-1', 'pulse', 'read')).toBe('off');
    expect(onError).toHaveBeenCalledWith(failure);
    const hard = createSiblingLevelReader({ onReadFailure: 'throw', access });
    await expect(hard('org-1', 'pulse', 'read')).rejects.toBe(failure);
  });

  it('offline allow all answers full without a read', async () => {
    offline();
    const access = vi.fn(async (): Promise<ModuleAccess> => 'locked');
    const read = createSiblingLevelReader({ onReadFailure: 'throw', access });
    expect(await read('org-1', 'pulse', 'write')).toBe('full');
    expect(access).not.toHaveBeenCalled();
  });
});

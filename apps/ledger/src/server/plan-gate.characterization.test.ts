/**
 * Characterization of Ledger's plan gate and entitlement readers (T-13, TD-05): what each answers
 * for full access, view only, not in the plan, the allow all switch and a failed entitlement read.
 * Only the reads of `@kitstak/entitlements` are replaced, so the app's own `entitlements.ts` and
 * `plan-gate.ts` run as they are. These pins must hold unchanged when the gate moves to a package.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  access: 'full' as 'full' | 'read_only' | 'locked',
  accessError: null as Error | null,
  flagsError: null as Error | null,
  calls: [] as string[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string, capability?: string) => {
    read.calls.push(`access:${orgId}:${module}:${capability}`);
    if (read.accessError) throw read.accessError;
    return read.access;
  },
  moduleFlags: async (_db: unknown, orgId: string) => {
    read.calls.push(`flags:${orgId}`);
    if (read.flagsError) throw read.flagsError;
    return { crm: true, wms: false, projects: true, pulse: false, crew: true, ledger: false };
  },
}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, run: () => unknown) => run() }));

const { assertPlanAllows, PLAN_LOCKED_MESSAGE, PLAN_READ_ONLY_MESSAGE } = await import('./plan-gate');
const { orgLedgerAccess, orgModuleFlags } = await import('./entitlements');
const { isDomainError } = await import('./errors');

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const org = { id: ORG_ID };

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

beforeEach(() => {
  // vitest.config sets allow all for the run; the explicit '0' enforces the gate.
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  read.access = 'full';
  read.accessError = null;
  read.flagsError = null;
  read.calls = [];
});

describe('Ledger plan gate, as it behaves today', () => {
  it('allowed: full access passes reads and writes, from one read of the ledger entitlement', async () => {
    await expect(assertPlanAllows(org, { write: false })).resolves.toBeUndefined();
    await expect(assertPlanAllows(org, { write: true })).resolves.toBeUndefined();
    expect(read.calls).toEqual([`access:${ORG_ID}:ledger:ledger.app`, `access:${ORG_ID}:ledger:ledger.app`]);
  });

  it('view only: reads pass, writes are refused with plan.read_only and 402', async () => {
    read.access = 'read_only';
    await expect(assertPlanAllows(org, { write: false })).resolves.toBeUndefined();
    const error = await caught(() => assertPlanAllows(org, { write: true }));
    expect(isDomainError(error)).toBe(true);
    expect(error).toMatchObject({
      code: 'plan.read_only',
      status: 402,
      message: 'Your plan is view only right now. Pick a plan in the Portal to make changes.',
    });
    expect(PLAN_READ_ONLY_MESSAGE).toBe(
      'Your plan is view only right now. Pick a plan in the Portal to make changes.',
    );
  });

  it('not entitled: reads and writes are refused with NOT_ENTITLED and 402', async () => {
    read.access = 'locked';
    for (const write of [false, true]) {
      const error = await caught(() => assertPlanAllows(org, { write }));
      expect(isDomainError(error)).toBe(true);
      expect(error).toMatchObject({
        code: 'NOT_ENTITLED',
        status: 402,
        message: 'Ledger is not in your plan yet. Add it in the Portal to use it.',
      });
    }
    expect(PLAN_LOCKED_MESSAGE).toBe('Ledger is not in your plan yet. Add it in the Portal to use it.');
  });

  it('the allow all switch passes everything without a read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.access = 'locked';
    read.accessError = new Error('must not be read');
    await expect(assertPlanAllows(org, { write: true })).resolves.toBeUndefined();
    expect(await orgLedgerAccess(org)).toBe('full');
    expect(await orgModuleFlags(ORG_ID)).toEqual({
      crm: true,
      wms: true,
      projects: true,
      pulse: true,
      crew: true,
      ledger: true,
    });
    expect(read.calls).toEqual([]);
  });

  it('a failed entitlement read is thrown as it is: the gate neither opens nor answers locked', async () => {
    read.accessError = new Error('database is down');
    for (const write of [false, true]) {
      const error = await caught(() => assertPlanAllows(org, { write }));
      expect(error).toBe(read.accessError);
      expect(isDomainError(error)).toBe(false);
    }
    expect(await caught(() => orgLedgerAccess(org))).toBe(read.accessError);
  });

  it('a failed read of the module flags answers every app locked (Ledger fails soft)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    read.flagsError = new Error('database is down');
    expect(await orgModuleFlags(ORG_ID)).toEqual({
      crm: false,
      wms: false,
      projects: false,
      pulse: false,
      crew: false,
      ledger: false,
    });
    expect(read.calls).toEqual([`flags:${ORG_ID}`]);
  });

  it('the module flags come from one read of the org', async () => {
    expect(await orgModuleFlags(ORG_ID)).toEqual({
      crm: true,
      wms: false,
      projects: true,
      pulse: false,
      crew: true,
      ledger: false,
    });
    expect(read.calls).toEqual([`flags:${ORG_ID}`]);
  });
});

/**
 * Characterization of the CRM's plan gate words and entitlement readers (T-13, TD-05). The CRM has
 * no `assertPlanAllows`: `withApi` in `api.ts` builds the two 402 envelopes from these words and
 * codes (pinned end to end, with a database, in `api-entitlements.test.ts`). This file pins the
 * words, the codes, the method rule and what `orgCrmAccess` answers for full access, view only,
 * not in the plan, the allow all switch and a failed read. Failing per module in the shell is
 * pinned in `entitlements-sibling.test.ts`. These pins must hold unchanged when the gate moves.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const read = vi.hoisted(() => ({
  access: 'full' as 'full' | 'read_only' | 'locked',
  accessError: null as Error | null,
  calls: [] as string[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string, capability?: string) => {
    read.calls.push(`access:${orgId}:${module}:${capability}`);
    if (read.accessError) throw read.accessError;
    return read.access;
  },
}));
vi.mock('@/server/db', () => ({ db: {} }));

const gate = await import('./plan-gate');
const { orgAppAccess, orgCrmAccess, orgHasCrmModule, orgModuleAccess } = await import('./entitlements');

const ORG = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  // vitest.config sets allow all for the run; the explicit '0' enforces the gate.
  vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  read.access = 'full';
  read.accessError = null;
  read.calls = [];
});

describe('CRM plan gate words, as they are today', () => {
  it('exports exactly the two sentences, the two codes and the method rule', () => {
    expect(Object.keys(gate).sort()).toEqual([
      'PLAN_LOCKED_CODE',
      'PLAN_LOCKED_MESSAGE',
      'PLAN_READ_ONLY_CODE',
      'PLAN_READ_ONLY_MESSAGE',
      'isPlanSafeMethod',
    ]);
    expect(gate.PLAN_READ_ONLY_MESSAGE).toBe(
      'Your plan is view only right now. Pick a plan in the Portal to make changes.',
    );
    expect(gate.PLAN_LOCKED_MESSAGE).toBe('CRM is not in your plan yet. Add it in the Portal to use it.');
    expect(gate.PLAN_READ_ONLY_CODE).toBe('plan.read_only');
    expect(gate.PLAN_LOCKED_CODE).toBe('entitlement.missing');
  });

  it('treats GET, HEAD and OPTIONS as reads and everything else as a write', () => {
    for (const method of ['GET', 'get', 'HEAD', 'OPTIONS']) expect(gate.isPlanSafeMethod(method)).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post'])
      expect(gate.isPlanSafeMethod(method)).toBe(false);
  });
});

describe('CRM entitlement readers, as they behave today', () => {
  it('allowed, view only and not entitled answer what the crm entitlement says', async () => {
    for (const access of ['full', 'read_only', 'locked'] as const) {
      read.access = access;
      expect(await orgCrmAccess(ORG)).toBe(access);
      expect(await orgHasCrmModule(ORG)).toBe(access === 'full');
    }
    expect(new Set(read.calls)).toEqual(new Set([`access:${ORG}:crm:crm.app`]));
  });

  it('the allow all switch answers full without a read', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    read.accessError = new Error('must not be read');
    expect(await orgCrmAccess(ORG)).toBe('full');
    expect(await orgModuleAccess(ORG)).toEqual({
      crm: 'full',
      wms: 'full',
      projects: 'full',
      pulse: 'full',
      crew: 'full',
      ledger: 'full',
    });
    expect(read.calls).toEqual([]);
  });

  it('a failed read of one app is thrown as it is, so the API can tell it from a locked app', async () => {
    read.accessError = new Error('database is down');
    await expect(orgCrmAccess(ORG)).rejects.toBe(read.accessError);
    await expect(orgAppAccess(ORG, 'wms')).rejects.toBe(read.accessError);
  });

  it('a failed read in the shell fails closed per module (every module locked, nothing thrown)', async () => {
    read.accessError = new Error('database is down');
    expect(await orgModuleAccess(ORG)).toEqual({
      crm: 'locked',
      wms: 'locked',
      projects: 'locked',
      pulse: 'locked',
      crew: 'locked',
      ledger: 'locked',
    });
    expect(read.calls).toHaveLength(6);
  });
});

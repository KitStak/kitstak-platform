/**
 * The plan gate (docs/ledger/SPEC.md 3.1, launched 2026-12-02): `orgLedgerAccess` reads the
 * `ledger` entitlement like Pulse reads `pulse`, and `assertPlanAllows` turns it into 402 answers.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isDomainError } from './errors';

const moduleAccess = vi.hoisted(() => ({
  value: 'locked' as 'full' | 'read_only' | 'locked',
  calls: [] as string[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, orgId: string, module: string) => {
    moduleAccess.calls.push(`${orgId}:${module}`);
    return moduleAccess.value;
  },
}));
vi.mock('@/server/db/scope', () => ({ asSystem: (_reason: string, run: () => unknown) => run() }));

const { orgLedgerAccess } = await import('./entitlements');
const { assertPlanAllows, PLAN_LOCKED_MESSAGE, PLAN_READ_ONLY_MESSAGE } = await import('./plan-gate');

const env = (values: Record<string, string>): NodeJS.ProcessEnv => values as unknown as NodeJS.ProcessEnv;
const NORTHWIND = '33333333-3333-4333-8333-333333333333';
const read = (relative: string) => readFileSync(path.resolve(__dirname, relative), 'utf8');

async function refusal(
  run: Promise<void>,
): Promise<{ status: number; code: string; message: string } | null> {
  try {
    await run;
    return null;
  } catch (error) {
    return isDomainError(error) ? { status: error.status, code: error.code, message: error.message } : null;
  }
}

describe('orgLedgerAccess', () => {
  beforeEach(() => {
    moduleAccess.value = 'locked';
    moduleAccess.calls = [];
  });

  it('enforces the plan in development and test when the switch is unset', async () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(await orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV }))).toBe('locked');
      expect(
        await orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV, ENTITLEMENTS_DEV_ALLOW_ALL: '' })),
      ).toBe('locked');
    }
    expect(moduleAccess.calls).toHaveLength(4);
    expect(new Set(moduleAccess.calls)).toEqual(new Set([`${NORTHWIND}:ledger`]));
  });

  it('only 1 or true opens the gate; anything else enforces it', async () => {
    expect(
      await orgLedgerAccess(
        { id: NORTHWIND },
        env({ NODE_ENV: 'development', ENTITLEMENTS_DEV_ALLOW_ALL: '0' }),
      ),
    ).toBe('locked');
    expect(
      await orgLedgerAccess(
        { id: NORTHWIND },
        env({ NODE_ENV: 'development', ENTITLEMENTS_DEV_ALLOW_ALL: '1' }),
      ),
    ).toBe('full');
    expect(moduleAccess.calls).toEqual([`${NORTHWIND}:ledger`]);
  });

  it('in production answers what the ledger entitlement says: full, view only or locked', async () => {
    for (const value of ['full', 'read_only', 'locked'] as const) {
      moduleAccess.value = value;
      expect(await orgLedgerAccess({ id: NORTHWIND }, env({ NODE_ENV: 'production' }))).toBe(value);
    }
  });

  it('locks an org with no id without reading anything', async () => {
    expect(await orgLedgerAccess({ id: null }, env({ NODE_ENV: 'production' }))).toBe('locked');
    expect(moduleAccess.calls).toEqual([]);
  });

  it('lets every org in when ENTITLEMENTS_DEV_ALLOW_ALL is true, even in production', async () => {
    expect(
      await orgLedgerAccess(
        { id: NORTHWIND },
        env({ NODE_ENV: 'production', ENTITLEMENTS_DEV_ALLOW_ALL: 'true' }),
      ),
    ).toBe('full');
  });
});

describe('assertPlanAllows', () => {
  beforeEach(() => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  });

  it('answers an org without Ledger with 402 NOT_ENTITLED, reads and writes alike', async () => {
    moduleAccess.value = 'locked';
    expect(await refusal(assertPlanAllows({ id: NORTHWIND }, { write: false }))).toEqual({
      status: 402,
      code: 'NOT_ENTITLED',
      message: PLAN_LOCKED_MESSAGE,
    });
    expect(PLAN_LOCKED_MESSAGE).toBe('Ledger is not in your plan yet. Add it in the Portal to use it.');
  });

  it('lets reads through in view only and refuses writes with the view only sentence', async () => {
    moduleAccess.value = 'read_only';
    expect(await refusal(assertPlanAllows({ id: NORTHWIND }, { write: false }))).toBeNull();
    expect(await refusal(assertPlanAllows({ id: NORTHWIND }, { write: true }))).toEqual({
      status: 402,
      code: 'plan.read_only',
      message: PLAN_READ_ONLY_MESSAGE,
    });
  });

  it('lets everything through with full access', async () => {
    moduleAccess.value = 'full';
    expect(await refusal(assertPlanAllows({ id: NORTHWIND }, { write: true }))).toBeNull();
  });
});

describe('every gate goes through the plan gate', () => {
  it('the agent endpoint (API tokens) asks the gate about the org of the token', () => {
    expect(read('agent/endpoint.ts')).toContain('assertPlanAllows({ id: orgId }, kind)');
  });

  it('route handlers, server actions, pages, cron and public links use it', () => {
    // API routes: the binding passes the org to the gate and says what a write is, and the shared
    // runner asks the gate before the permission check and the handler (`@kitstak/auth/route-runner`).
    expect(read('http/api.ts')).toContain(
      'assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind)',
    );
    expect(read('http/api.ts')).toContain('write: () => !isPlanSafeMethod(request.method),');
    expect(read('../../../../packages/auth/src/route-runner.ts')).toContain(
      'await runner.assertPlanAllows(context, { write: call.write() })',
    );
    // Server actions: the binding passes the org to the gate, and the shared runner asks it before
    // the permission check and the handler (`@kitstak/auth/action-runner`).
    expect(read('actions/_action.ts')).toContain(
      'assertPlanAllows: (context, kind) => assertPlanAllows(context.org, kind)',
    );
    expect(read('../../../../packages/auth/src/action-runner.ts')).toContain(
      'await runner.assertPlanAllows(context, { write: options.read !== true })',
    );
    expect(read('page.ts')).toContain('await orgLedgerAccess(context.org)');
    expect(read('domain/cron.ts')).toContain('await orgLedgerAccess(org)');
    expect(read('domain/public-links.ts')).toContain('await orgLedgerAccess({ id: row.org_id })');
  });

  it('the lock screen links to Portal billing with Ledger turned on', () => {
    expect(read('../features/shell/locked-frame.tsx')).toContain('<PlanLockScreen app="ledger"');
    expect(read('plan.ts')).toContain("ledgerBillingLink({ to: 'add', product: 'ledger' }");
    expect(read('../features/shell/shell-frame.tsx')).toContain(
      'plan.lock ?? planLockFallback(context.org.id)',
    );
  });

  it('nothing in Ledger calls the retired preview gate', () => {
    for (const file of [
      'entitlements.ts',
      'plan-gate.ts',
      'page.ts',
      'domain/cron.ts',
      'domain/public-links.ts',
    ])
      expect(read(file)).not.toMatch(/previewAccess|KITSTAK_PREVIEW_ORGS/);
  });
});

/**
 * Pins what the org scope and the owner handle of this app do, statement for statement, so the
 * shared code behind `scope.ts` and `system.ts` cannot drift from it. No database needed.
 */
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as scope from '@/server/db/scope';
import { dbGuardStatus, systemDb } from '@/server/db/system';

const APP = {
  name: 'ledger',
  flag: 'LEDGER_DB_GUARD',
  role: 'ledger_app',
  slots: '__kitstakLedger',
} as const;
/** How `active` of the health status is found: `inForce` (the kept check) or `ready` (the fresh check). */
const ACTIVE_FROM = 'inForce' as 'inForce' | 'ready';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const { asSystem, currentDbScope, DbGuardError, guardSetup, scoped, systemOrg, withOrg } = scope;
const slot = globalThis as unknown as Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  ownerQuery: vi.fn(),
  getOwnerPool: vi.fn(),
  refreshGuardRole: vi.fn(),
  dbGuardInForce: vi.fn(),
}));
vi.mock('@/server/db', () => ({
  schema: {},
  getOwnerPool: mocks.getOwnerPool,
  refreshGuardRole: mocks.refreshGuardRole,
  dbGuardInForce: mocks.dbGuardInForce,
}));

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('DATABASE_URL', 'postgres://someone@localhost/kitstak');
  vi.stubEnv(APP.flag, '1');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  scope.dbGuardRefusals(true);
  vi.unstubAllEnvs();
});

describe(`the ${APP.name} org scope`, () => {
  it('opens a statement with the plain role and both workspace settings', () => {
    expect(scope.DB_GUARD_ROLE).toBe(APP.role);
    expect(withOrg(A.toUpperCase(), guardSetup)).toBe(
      `SET LOCAL ROLE "${APP.role}"; SELECT set_config('${APP.name}.org_id', '${A}', true), set_config('core.org_id', '${A}', true)`,
    );
    expect(withOrg(A, currentDbScope)).toEqual({ org: A, system: false });
    expect(currentDbScope()).toBeNull();
  });

  it('refuses a statement with no workspace and records it', () => {
    expect(guardSetup).toThrow(DbGuardError);
    expect(guardSetup).toThrow(/no workspace scope/);
    expect(slot[`${APP.slots}GuardRefusals`]).toHaveLength(2);
    expect(console.error).toHaveBeenCalledWith(
      `[${APP.name}] database guard refused a statement`,
      expect.stringContaining('DbGuardError'),
    );
    expect(scope.dbGuardRefusals(true)).toHaveLength(2);
    expect(scope.dbGuardRefusals()).toEqual([]);
    for (let n = 0; n < 60; n += 1) scope.noteRefusal(String(n));
    expect(scope.dbGuardRefusals()).toHaveLength(50);
    expect(scope.dbGuardRefusals(true).at(-1)).toBe('59');
    scope.notePermissionDenied({ code: '23505', message: 'duplicate' });
    scope.notePermissionDenied(null);
    expect(scope.dbGuardRefusals()).toEqual([]);
    scope.notePermissionDenied({ code: '42501', message: 'permission denied for table x' });
    expect(scope.dbGuardRefusals(true)[0]).toContain(
      'The plain role was refused: permission denied for table x',
    );
  });

  it('is on in production and for a service login whatever the flag says, and by flag elsewhere', () => {
    for (const [flag, on] of [
      ['1', true],
      [' TRUE ', true],
      ['on', true],
      ['0', false],
      ['yes', false],
      ['', false],
    ] as const) {
      vi.stubEnv(APP.flag, flag);
      expect(scope.dbGuardOn(), flag).toBe(on);
    }
    expect(scope.dbGuardRequired()).toBe(false);
    expect(guardSetup()).toBeNull();
    vi.stubEnv('DATABASE_URL', 'postgresql://kitstak_any@localhost/kitstak');
    expect([scope.dbGuardRequired(), scope.dbGuardOn()]).toEqual([true, true]);
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect([scope.dbGuardRequired(), scope.dbGuardOn()]).toEqual([true, true]);
    expect(guardSetup).toThrow(DbGuardError);
  });

  it('never changes workspace half way through a call chain', () => {
    expect(() => withOrg('not-a-uuid', guardSetup)).toThrow('must be a uuid');
    expect(() => withOrg('', guardSetup)).toThrow(DbGuardError);
    withOrg(A, () => {
      expect(withOrg(A.toUpperCase(), currentDbScope)).toEqual({ org: A, system: false });
      expect(() => withOrg(B, guardSetup)).toThrow('tried to act for another workspace');
      expect(guardSetup()).toContain(A);
    });
  });

  it('runs system work as the owner and keeps the workspace of its caller', () => {
    asSystem('test', () => {
      expect(guardSetup()).toBeNull();
      expect(currentDbScope()).toEqual({ org: null, system: true });
      expect(systemOrg()).toBeUndefined();
      expect(withOrg(B, guardSetup)).toContain(`'core.org_id', '${B}'`);
    });
    withOrg(A, () =>
      asSystem('test', () => {
        expect([guardSetup(), systemOrg()]).toEqual([null, A]);
        expect(withOrg(A, guardSetup)).toContain(`SET LOCAL ROLE "${APP.role}"`);
        expect(() => withOrg(B, guardSetup)).toThrow(DbGuardError);
        expect(() => asSystem('other', guardSetup, B)).toThrow('Invalid system workspace scope.');
        expect(() => asSystem('none', guardSetup, '')).toThrow('Invalid system workspace scope.');
      }),
    );
    expect(asSystem('named', systemOrg, B.toUpperCase())).toBe(B);
    expect(() => asSystem('bad', systemOrg, 'x')).toThrow(DbGuardError);
  });

  it('ties a scoped function to the workspace of its argument, lazy queries included', async () => {
    const byContext = scoped(function listThings(ctx: { orgId: string }, more?: number) {
      return more ?? (ctx.orgId && currentDbScope()?.org);
    });
    const second = scoped(
      (tx: null, orgId: string) => ({ then: (ok: (v: unknown) => void) => ok(tx ?? orgId + guardSetup()) }),
      1,
    );
    expect([byContext.name, byContext.length]).toEqual(['listThings', 2]);
    expect(byContext({ orgId: A })).toBe(A);
    expect(await second(null, B)).toContain(`${B}SET LOCAL ROLE`);
    expect(() => byContext({} as { orgId: string })).toThrow('listThings was called without a workspace.');
    expect(() => byContext(null as unknown as { orgId: string })).toThrow(DbGuardError);
    expect(() => withOrg(A, () => byContext({ orgId: B }))).toThrow(DbGuardError);
    expect(slot[`${APP.slots}Scope`]).toBeDefined();
  });
});

describe(`the ${APP.name} owner handle`, () => {
  const check = { ready: true, definite: true, reason: null, login: 'app', loginCanStepOut: false };
  beforeEach(() => {
    delete slot[`${APP.slots}SystemDb`];
    mocks.ownerQuery
      .mockReset()
      .mockResolvedValue({ rows: [], rowCount: 0, fields: [], command: 'SELECT', oid: 0 });
    mocks.getOwnerPool.mockReset().mockReturnValue({ query: mocks.ownerQuery });
    mocks.refreshGuardRole.mockReset().mockResolvedValue(check);
    mocks.dbGuardInForce.mockReset().mockReturnValue({ requested: true, active: true, check });
  });

  it('opens the owner pool on first use and runs with no role and no workspace setting', async () => {
    expect(mocks.getOwnerPool).not.toHaveBeenCalled();
    await systemDb.execute(sql`select 1`);
    await withOrg(A, () => systemDb.execute(sql`select 2`));
    expect(mocks.getOwnerPool).toHaveBeenCalledTimes(1);
    expect(slot[`${APP.slots}SystemDb`]).toBeDefined();
    const sent = mocks.ownerQuery.mock.calls.map(([query]) => (query as { text: string }).text);
    expect(sent).toEqual(['select 1', 'select 2']);
    expect(scope.dbGuardRefusals()).toEqual([]);
  });

  it('reports the guard: asked for, in force, and what the fresh check found', async () => {
    expect(await dbGuardStatus()).toEqual({
      on: true,
      active: true,
      ready: true,
      reason: null,
      role: APP.role,
      login: 'app',
      loginCanStepOut: false,
    });
    mocks.dbGuardInForce.mockReturnValue({ requested: true, active: false, check: null });
    expect((await dbGuardStatus()).active).toBe(ACTIVE_FROM === 'ready');
    mocks.dbGuardInForce.mockReturnValue({ requested: true, active: true, check });
    mocks.refreshGuardRole.mockResolvedValue({ ...check, ready: false, reason: 'no role' });
    expect(await dbGuardStatus()).toMatchObject({
      active: ACTIVE_FROM === 'inForce',
      ready: false,
      reason: 'no role',
    });
    vi.stubEnv(APP.flag, '0');
    expect(await dbGuardStatus()).toMatchObject({ on: false, active: false });
  });
});

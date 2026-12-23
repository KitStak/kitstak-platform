import { afterEach, expect, it, vi } from 'vitest';
import { createDbGuardStatus, createDbScope, createOwnerHandle, DbGuardError } from './db-scope';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const bind = (app: string, flag = '1') =>
  createDbScope({
    app,
    guardRole: `${app}_app`,
    orgSetting: `${app}.org_id`,
    guardFlag: () => flag,
    globalPrefix: `__kitstakTest${app}`,
  });

afterEach(() => vi.unstubAllEnvs());

it('keeps the scope of each app apart and writes only its own role and setting', () => {
  const one = bind('one');
  const two = bind('two');
  one.withOrg(A, () => {
    expect(one.guardSetup()).toBe(
      `SET LOCAL ROLE "one_app"; SELECT set_config('one.org_id', '${A}', true), set_config('core.org_id', '${A}', true)`,
    );
    expect(two.currentDbScope()).toBeNull();
    expect(two.withOrg(B, two.guardSetup)).toContain(
      `SET LOCAL ROLE "two_app"; SELECT set_config('two.org_id', '${B}'`,
    );
  });
  expect(bind('one').withOrg(A, () => one.currentDbScope())).toEqual({ org: A, system: false });
});

it('refuses a statement with no workspace, and a role or setting that is not a plain name', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const scope = bind('three');
  expect(scope.guardSetup).toThrow(DbGuardError);
  expect(scope.dbGuardRefusals(true)).toHaveLength(1);
  expect(bind('four', '0').guardSetup()).toBeNull();
  vi.stubEnv('NODE_ENV', 'production');
  expect(bind('four', '0').guardSetup).toThrow(DbGuardError);
  bind('four').dbGuardRefusals(true);
  const options = {
    app: 'x',
    guardRole: 'x_app',
    orgSetting: 'x.org_id',
    guardFlag: () => '1',
    globalPrefix: '__x',
  };
  expect(() => createDbScope({ ...options, guardRole: 'x"; RESET ROLE; --' })).toThrow(DbGuardError);
  expect(() => createDbScope({ ...options, orgSetting: "x.org_id', 'y" })).toThrow(DbGuardError);
});

it('opens the owner handle once, and asks whether the plain role works only when the guard is on', async () => {
  const open = vi.fn(() => ({
    name: 'db',
    who() {
      return this.name;
    },
  }));
  const handle = createOwnerHandle('__kitstakTestOwnerHandle', open);
  expect(open).not.toHaveBeenCalled();
  expect([handle.who(), handle.name]).toEqual(['db', 'db']);
  expect(open).toHaveBeenCalledTimes(1);
  const fresh = { ready: true, reason: null, login: 'app', loginCanStepOut: false };
  const plainRoleWorks = vi.fn(() => false);
  let on = false;
  const status = createDbGuardStatus({
    role: 'x_app',
    dbGuardOn: () => on,
    refreshGuardRole: async () => fresh,
    plainRoleWorks,
  });
  expect(await status()).toEqual({ ...fresh, on: false, active: false, role: 'x_app' });
  expect(plainRoleWorks).not.toHaveBeenCalled();
  on = true;
  expect(await status()).toMatchObject({ on: true, active: false, ready: true });
  expect(plainRoleWorks).toHaveBeenCalledWith(fresh);
});

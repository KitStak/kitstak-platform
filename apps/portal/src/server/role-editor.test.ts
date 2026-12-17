import { expect, it, vi } from 'vitest';
const { transaction, session, active, fresh, assignRole } = vi.hoisted(() => ({
  transaction: vi.fn(),
  session: vi.fn(),
  active: vi.fn(),
  fresh: vi.fn(() => false),
  assignRole: vi.fn(),
}));
vi.mock('./db', () => ({ db: { transaction } }));
vi.mock('./session', () => ({ getSession: session }));
vi.mock('./orgs', () => ({ resolveActiveOrg: active }));
vi.mock('./account', () => ({ isFreshSession: fresh }));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  disabledFeatures: vi.fn(async () => new Set<string>()),
}));
vi.mock('./entitlements', () => ({
  getOrgPlan: async () => ({
    disabled: new Set(),
    modules: [{ module: 'wms', entitled: true, plan: { access: 'full' } }],
  }),
}));
vi.mock('@kitstak/db/member-roles', () => ({
  ROLE_APPS: ['core', 'wms', 'projects', 'crew'],
  usesCoreRoles: () => true,
  assignRole,
  loadAssignments: async () => [
    {
      app: 'wms',
      role: 'custom:floor',
      permissions: ['wms.add_ons.view'],
      denies: ['wms.carrier_cost'],
      scopes: { warehouse: ['north'], client: 'all' },
    },
    { app: 'core', role: 'core.owner', permissions: ['core.roles.read', 'core.roles.update'] },
  ],
}));
import { disabledFeatures } from '@kitstak/entitlements';
import { changeRole, roleScopes } from './role-editor';
const orgId = 'f23be990-88a0-4092-b171-3570d6dc8bc1';
it('requires both WMS dimensions, preserving finite scope and explicit all', () => {
  const form = new FormData();
  form.set('warehouse', 'north, south');
  expect(() => roleScopes('wms', form)).toThrow();
  form.set('client', 'all');
  expect(roleScopes('wms', form)).toEqual({ warehouse: ['north', 'south'], client: 'all' });
  for (const value of ['', 'all,other', 'c1,']) {
    form.set('client', value);
    expect(() => roleScopes('wms', form)).toThrow();
  }
});
it('requires explicit project and site scopes with valid ids', () => {
  const form = new FormData();
  for (const [app, key] of [
    ['projects', 'project'],
    ['crew', 'site'],
  ] as const) {
    form.set(key, 'invalid');
    expect(() => roleScopes(app, form)).toThrow();
    form.set(key, orgId);
    expect(roleScopes(app, form)).toEqual({ [key]: [orgId] });
  }
});
it('rejects unsigned, stale and cross-tenant changes before starting a write', async () => {
  const form = new FormData();
  form.set('orgId', orgId);
  form.set('app', 'core');
  form.set('operation', 'create');
  expect(await changeRole(form)).toBe(false);
  session.mockResolvedValue({ user: { id: 'user' }, session: { createdAt: new Date(0) } });
  active.mockResolvedValue({ id: orgId });
  expect(await changeRole(form)).toBe(false);
  fresh.mockReturnValue(true);
  active.mockResolvedValue({ id: 'other' });
  expect(await changeRole(form)).toBe(false);
  expect(transaction).not.toHaveBeenCalled();
});
it('passes the finite grant through to the store for scope checks while blocking self and add-on changes', async () => {
  session.mockResolvedValue({ user: { id: orgId }, session: { createdAt: new Date() } });
  active.mockResolvedValue({ id: orgId });
  fresh.mockReturnValue(true);
  transaction.mockImplementation((fn) => fn({ execute: async () => ({ rows: [] }) }));
  const form = new FormData();
  for (const [key, value] of Object.entries({
    orgId,
    userId: orgId,
    app: 'wms',
    operation: 'assign',
    role: orgId,
    warehouse: 'north',
    client: 'all',
  }))
    form.set(key, value);
  expect(await changeRole(form)).toBe(false);
  form.set('userId', '5ac40cdd-c982-4e82-a09d-6a1fc95f55f1');
  form.set('role', 'pulse.sees_money');
  expect(await changeRole(form)).toBe(false);
  form.set('role', orgId);
  for (const disabled of ['core.org', 'wms.app']) {
    vi.mocked(disabledFeatures).mockResolvedValueOnce(new Set([disabled]));
    expect(await changeRole(form)).toBe(false);
  }
  expect(await changeRole(form)).toBe(true);
  expect(assignRole).toHaveBeenCalledTimes(1);
  expect(assignRole.mock.calls[0]?.[1].grantor.principal.assignments[0]).toMatchObject({
    permissions: ['wms.add_ons.view'],
    denies: ['wms.carrier_cost'],
    scopes: { warehouse: ['north'], client: 'all' },
  });
});

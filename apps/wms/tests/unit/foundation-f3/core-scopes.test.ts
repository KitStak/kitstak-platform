import { expect, it, vi } from 'vitest';
import { resolveAppAssignments } from '@kitstak/db/member-roles';
import { TEMPLATES } from '@kitstak/permissions/apps/wms';
import { canSelfApprove } from '@/server/repositories/counts-ops';
import { scanViewAllowed } from '@/server/repositories/counts-scan-jobs';
import { createWarehouse } from '@/server/repositories/warehouses';
import { changeLogResultOrDeleted } from '@/server/repositories/locations-shared';
import { notFoundError } from '@/server/api/errors';
import { passwordLoginBlockedBySso } from '@/server/repositories/apps-sso';
import { orgIdForDb } from '@/server/tenancy/registry';
import { buildAuthContext } from '@/server/auth/context';
import type { SessionUser } from '@/server/auth/session';
import { allows, loadPermissions } from '@/server/auth/permissions';
import type { AppDb } from '@/server/api/db';

vi.mock('@kitstak/db/member-roles', async (original) => ({
  ...(await original<typeof import('@kitstak/db/member-roles')>()),
  usesCoreRoles: () => true,
  resolveAppAssignments: vi.fn(async () => [
    {
      app: 'wms',
      role: 'left',
      permissions: ['wms.products.view', 'wms.products.edit'],
      scopes: { warehouse: ['a'], client: 'all' },
    },
    {
      app: 'wms',
      role: 'right',
      permissions: ['wms.products.view'],
      scopes: { warehouse: ['b'], client: 'all' },
    },
  ]),
}));

const db = {} as AppDb;
const user = { id: 'u', role: 'viewer', orgId: 'org', allClients: true } as const;

it('keeps a read grant spanning two roles and refuses a partial write grant', async () => {
  const grant = await loadPermissions(db, user, { warehouseIds: ['a', 'b'], clientIds: 'all' });
  expect(grant.permissions.has('settings.products.view')).toBe(true);
  expect(allows({ ...grant, user }, ['settings.products.view'])).toBe(true);
  expect(allows({ ...grant, user }, ['settings.products.edit'])).toBe(false);
});

it('keeps a write grant only on the warehouse covered by the assigning role', async () => {
  for (const id of ['a', 'b', 'other']) {
    const grant = await loadPermissions(db, user, { warehouseIds: [id], clientIds: 'all' });
    expect(allows({ ...grant, user }, ['settings.products.edit'])).toBe(id === 'a');
  }
});

it('narrows a legacy all-client profile to a finite Core range before granting access', async () => {
  const role = {
    app: 'wms',
    role: 'custom',
    permissions: ['wms.products.view'],
    scopes: { warehouse: ['a'], client: ['x'] },
  } as const;
  vi.mocked(resolveAppAssignments).mockResolvedValueOnce([role]);
  const grant = await loadPermissions(db, user, { warehouseIds: ['a', 'b'], clientIds: 'all' });
  expect(grant.permissionScope).toEqual({ warehouseIds: ['a'], clientIds: ['x'] });
  expect(allows({ ...grant, user }, ['settings.products.view'])).toBe(true);
  vi.mocked(resolveAppAssignments).mockResolvedValueOnce([role]);
  const outside = await loadPermissions(db, user, { warehouseIds: ['a'], clientIds: ['y'] });
  expect(outside.permissions.size).toBe(0);
  vi.mocked(resolveAppAssignments).mockResolvedValueOnce([{ ...role, scopes: { warehouse: ['a'] } }]);
  const missing = await loadPermissions(db, user, { warehouseIds: ['a'], clientIds: 'all' });
  expect(missing.permissions.size).toBe(0);
});

vi.mock('@/server/auth/scope', async (original) => ({
  ...(await original<typeof import('@/server/auth/scope')>()),
  getScope: async () => ({ warehouseIds: ['a', 'b'], clientIds: 'all' }),
}));

it('applies the selected range before combining disjoint read and edit roles', async () => {
  for (const [warehouseId, clientId, read, edit] of [
    ['a', 'x', true, false],
    ['b', 'y', false, true],
    ['a', 'y', false, false],
    ['b', 'x', false, false],
  ] as const) {
    vi.mocked(resolveAppAssignments).mockResolvedValueOnce([
      {
        app: 'wms',
        role: 'read',
        permissions: ['wms.products.view'],
        scopes: { warehouse: ['a'], client: ['x'] },
      },
      {
        app: 'wms',
        role: 'edit',
        permissions: ['wms.products.edit'],
        scopes: { warehouse: ['b'], client: ['y'] },
      },
    ]);
    const auth = await buildAuthContext(db, user as SessionUser, { warehouseId, clientId });
    expect(allows(auth, ['settings.products.view'])).toBe(read);
    expect(allows(auth, ['settings.products.edit'])).toBe(edit);
    expect(auth.scope).toEqual(auth.viewScope);
    expect(auth.scope).toEqual(
      read || edit
        ? { warehouseIds: [warehouseId], clientIds: [clientId] }
        : { warehouseIds: [], clientIds: [] },
    );
  }
});

it('T-08 demoting a legacy admin removes Instant Count self-approval in the same session', async () => {
  const stale = { ...user, role: 'admin' } as SessionUser;
  const scopes = { warehouse: ['a'], client: 'all' } as const;
  const admin = {
    app: 'wms',
    role: 'wms.admin',
    permissions: TEMPLATES.find((t) => t.id === 'wms.admin')!.permissions,
    scopes,
  } as const;
  const instant = {
    app: 'wms',
    role: 'custom:counter',
    permissions: [
      'wms.mobile_instant_count.create_new_instant_count',
      'wms.mobile_instant_count.complete_count_and_update_inventory',
    ],
    scopes: { warehouse: ['a', 'b'], client: 'all' },
  } as const;
  vi.mocked(resolveAppAssignments).mockResolvedValueOnce([
    { ...admin, scopes: { warehouse: 'all', client: 'all' } },
  ]);
  const original = await buildAuthContext(db, stale);
  expect(original.user.role).toBe('admin');
  expect(canSelfApprove(original)).toBe(true);
  expect(scanViewAllowed(original, 'pool')).toBe(true);
  for (const roles of [[instant], [instant, admin]]) {
    vi.mocked(resolveAppAssignments).mockResolvedValueOnce(roles);
    const current = await buildAuthContext(db, stale);
    expect(current.user.role).not.toBe('admin');
    expect(current.roleKeys).not.toContain('admin');
    expect(current.permissions.has('mobile.instant_count.create_new_instant_count')).toBe(true);
    expect(current.permissions.has('mobile.instant_count.complete_count_and_update_inventory')).toBe(true);
    expect(canSelfApprove(current)).toBe(false);
    expect(scanViewAllowed(current, 'mine')).toBe(false);
    expect(scanViewAllowed(current, 'pool')).toBe(false);
  }
  expect(stale.role).toBe('admin');
});

vi.mock('@/server/tenancy/registry', async (original) => ({
  ...(await original<typeof import('@/server/tenancy/registry')>()),
  orgIdForDb: vi.fn(async () => 'org'),
}));

function oneRow(row: object) {
  const query = { select: () => query, from: () => query, where: () => query, limit: async () => [row] };
  return query as unknown as AppDb;
}

it('T-08 scoped admins can approve local counts but cannot create warehouses or read unparented deletes', async () => {
  for (const scopes of [
    { warehouse: ['a'], client: 'all' },
    { warehouse: 'all', client: ['x'] },
    { warehouse: ['a', 'b'], client: 'all' },
  ] as const) {
    vi.mocked(resolveAppAssignments).mockResolvedValueOnce([
      {
        app: 'wms',
        role: 'wms.admin',
        permissions: TEMPLATES.find((t) => t.id === 'wms.admin')!.permissions,
        scopes,
      },
    ]);
    const auth = await buildAuthContext(db, { ...user, role: 'admin' } as SessionUser, {
      warehouseId: 'a',
      clientId: 'x',
    });
    expect(canSelfApprove(auth)).toBe(true);
    expect(auth.roleKeys).not.toContain('admin');
    expect(auth.user.role).not.toBe('admin');
    await expect(
      createWarehouse(db, auth, { userId: user.id, source: 'test' }, {} as never),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const missing = notFoundError('Location');
    await expect(
      changeLogResultOrDeleted(
        oneRow({ parentType: null, parentId: null }),
        auth,
        'location',
        'deleted',
        { page: 1, ps: 10 },
        () => {
          throw missing;
        },
      ),
    ).rejects.toBe(missing);
  }
});

it('T-08 enforced SSO exempts only an explicitly unbounded Core admin, failing closed without a tenant', async () => {
  const sso = oneRow({
    isActive: true,
    settings: { issuer: 'https://identity.example', clientId: 'wms', enforce: true },
  });
  const admin = {
    app: 'wms',
    role: 'wms.admin',
    permissions: TEMPLATES.find((t) => t.id === 'wms.admin')!.permissions,
  } as const;
  for (const [scopes, blocked] of [
    [{ warehouse: 'all', client: 'all' }, false],
    [{ warehouse: 'all', client: 'all', site: ['only'] }, true],
    [{ warehouse: ['a'], client: 'all' }, true],
    [{ warehouse: 'all', client: ['x'] }, true],
    [{ warehouse: 'all' }, true],
  ] as const) {
    vi.mocked(resolveAppAssignments).mockResolvedValueOnce([{ ...admin, scopes }]);
    expect(await passwordLoginBlockedBySso(sso, user.id)).toBe(blocked);
  }
  vi.mocked(resolveAppAssignments).mockResolvedValueOnce([]);
  expect(await passwordLoginBlockedBySso(sso, user.id)).toBe(true);
  vi.mocked(orgIdForDb).mockResolvedValueOnce(null);
  expect(await passwordLoginBlockedBySso(sso, user.id)).toBe(true);
});

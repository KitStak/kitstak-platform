import { expect, it, vi } from 'vitest';
import { resolveAppAssignments } from '@kitstak/db/member-roles';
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

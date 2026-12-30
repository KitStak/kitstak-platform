/**
 * F-110 (audit AF-07): a user can only give permissions they have themselves. A supervisor-like
 * role that may edit roles and users can't create a role above itself, add a permission it
 * lacks to its own role, copy a stronger role, lift a restriction that applies to it, or assign
 * a stronger role to anyone (itself included). A user with every permission is unaffected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { account, user } from '@kitstak/db/schema';
import { RETIRED_WMS_PERMISSIONS } from '@kitstak/db/wms-retired-permissions';
import type { AuthContext } from '@/server/auth/context';
import { AppError } from '@/server/api/errors';
import { GRANT_LIMIT_MESSAGE } from '@/server/auth/grant-limit';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  SUPERVISOR_CLERK_PERMISSIONS,
} from '@/server/auth/permission-catalog';
import { loadPermissions } from '@/server/auth/permissions';
import * as schema from '@/server/db/schema';
import { roleSchema, withImpliedViews, type RoleSave } from '@/lib/grid-defs/admin/roles';
import {
  createRole,
  duplicateRole,
  getRole,
  rolePermissionKeys,
  setRestrictions,
  updateRole,
} from '@/server/repositories/roles';
import { getUser, updateUser } from '@/server/repositories/users';
import { importUserLinkRow, importUserRow, saveInputOf } from '@/server/repositories/users-import';
import { renderTenantMigration, TENANT_MIGRATIONS } from '@/server/tenancy/migrations';
import { createWorld, type World } from '../foundation/domain/fixtures';

/** What the supervisor-like role holds: role and user management plus one operational page. */
const SUPERVISOR_PERMS = withImpliedViews([
  'settings.roles.view',
  'settings.roles.create',
  'settings.roles.edit',
  'settings.roles.manage_restrictions',
  'settings.users.view',
  'settings.users.create',
  'settings.users.edit',
  'settings.users.import_file',
  'inventory.count_plans.view',
]);
/** A permission the supervisor-like role does not hold. */
const LACKING = 'fulfillment.shipment_orders.view';

const scopeOf = (w: World) => ({ warehouseIds: [w.warehouseId], clientIds: 'all' as const });

const adminAuth = (w: World): AuthContext =>
  ({
    scope: scopeOf(w),
    viewScope: scopeOf(w),
    permissions: new Set(PERMISSION_KEYS),
    restrictions: [],
    roleKeys: ['admin'],
    user: { id: w.userId, name: 'Admin', email: 'admin@test.io', role: 'admin' },
    context: { warehouseId: null, clientId: null },
  }) as unknown as AuthContext;

const actorOf = (userId: string) => ({ userId, source: 'Web' });

async function insertRole(
  w: World,
  name: string,
  permissions: readonly string[],
  restrictions: ('carrier_cost' | 'carrier_account_data' | 'rate_shopping_data')[] = [],
): Promise<string> {
  const id = (
    await w.db
      .insert(schema.roles)
      .values({ key: name.toLowerCase().replace(/\W+/g, '_'), name, category: 'Operation', restrictions })
      .returning({ id: schema.roles.id })
  )[0].id;
  await w.db
    .insert(schema.rolePermissions)
    .values(permissions.map((permission) => ({ roleId: id, permission })));
  return id;
}

const roleInput = (name: string, permissions: readonly string[], version?: number): RoleSave => ({
  name,
  description: 'F-110 test role',
  category: 'Operation',
  permissions: [...permissions],
  ...(version === undefined ? {} : { version }),
});

async function expectForbidden(run: Promise<unknown>, pattern: RegExp): Promise<void> {
  const error = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe('FORBIDDEN');
  expect((error as AppError).status).toBe(403);
  expect((error as AppError).message).toMatch(pattern);
}

describe('F-110: the role editor only gives permissions the editor has', () => {
  let w: World;
  let supervisorRoleId: string;
  let strongRoleId: string;
  let supervisorId: string;
  let clerkId: string;
  let supervisor: AuthContext;

  beforeEach(async () => {
    w = await createWorld();
    supervisorRoleId = await insertRole(w, 'Shift Supervisor', SUPERVISOR_PERMS);
    strongRoleId = await insertRole(w, 'Strong', [...SUPERVISOR_PERMS, LACKING]);
    await insertRole(w, 'Floor', ['inventory.count_plans.view']);
    supervisorId = (
      await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
        email: 'sup@x.io',
        name: 'Sam Supervisor',
        roleName: 'Shift Supervisor',
        defaultWarehouseCode: 'MLT1',
      })
    ).entityId;
    clerkId = (
      await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
        email: 'clerk@x.io',
        name: 'Casey Clerk',
        roleName: 'Floor',
        defaultWarehouseCode: 'MLT1',
      })
    ).entityId;
    const grant = await loadPermissions(w.db, { id: supervisorId, role: 'operator' });
    supervisor = {
      ...grant,
      scope: scopeOf(w),
      viewScope: scopeOf(w),
      user: { id: supervisorId, name: 'Sam Supervisor', email: 'sup@x.io', role: 'operator' },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    expect(supervisor.permissions.has('settings.roles.edit')).toBe(true);
    expect(supervisor.permissions.has(LACKING)).toBe(false);
  });
  afterEach(() => w.close());

  it('(a) refuses to create a role with a permission the creator lacks', async () => {
    await expectForbidden(
      createRole(w.db, supervisor, actorOf(supervisorId), roleInput('Escalated', [LACKING])),
      /^You can only give permissions you have yourself\. You don't have: Shipment Orders: View\.$/,
    );
    const rows = await w.db.select().from(schema.roles).where(eq(schema.roles.name, 'Escalated'));
    expect(rows).toHaveLength(0);
    // Within its own permissions the supervisor can still create roles.
    const ok = await createRole(
      w.db,
      supervisor,
      actorOf(supervisorId),
      roleInput('Counter', ['inventory.count_plans.view']),
    );
    expect((await getRole(w.db, ok.id)).permissions).toEqual(['inventory.count_plans.view']);
  });

  it('(b) refuses to add a permission the editor lacks to their own role', async () => {
    const before = await getRole(w.db, supervisorRoleId);
    await expectForbidden(
      updateRole(
        w.db,
        supervisor,
        actorOf(supervisorId),
        supervisorRoleId,
        roleInput(before.name, [...before.permissions, LACKING], before.version),
      ),
      new RegExp(`^${GRANT_LIMIT_MESSAGE.replace('.', '\\.')}`),
    );
    expect(new Set(await rolePermissionKeys(w.db, supervisorRoleId))).toEqual(new Set(SUPERVISOR_PERMS));
    // Renaming and dropping a permission are not grants.
    const kept = before.permissions.filter((k) => k !== 'settings.users.import_file');
    await updateRole(
      w.db,
      supervisor,
      actorOf(supervisorId),
      supervisorRoleId,
      roleInput('Shift Lead', kept, before.version),
    );
    expect(new Set(await rolePermissionKeys(w.db, supervisorRoleId))).toEqual(new Set(kept));
  });

  it('(b) refuses to copy a role that holds more than the copier', async () => {
    await expectForbidden(
      duplicateRole(w.db, supervisor, actorOf(supervisorId), strongRoleId),
      /^You can only give permissions you have yourself\. The Strong role has permissions you don't have: Shipment Orders: View\.$/,
    );
  });

  it('(c) refuses to assign a stronger role to another user or to themselves', async () => {
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await expectForbidden(
      updateUser(w.db, supervisor, actorOf(supervisorId), clerkId, {
        ...clerk,
        roleIds: [...clerk.roleIds, strongRoleId],
      }),
      /The Strong role has permissions you don't have: Shipment Orders: View\.$/,
    );
    const self = saveInputOf(await getUser(w.db, supervisorId));
    await expectForbidden(
      updateUser(w.db, supervisor, actorOf(supervisorId), supervisorId, {
        ...self,
        roleIds: [strongRoleId],
      }),
      /The Strong role has permissions you don't have/,
    );
    expect((await getUser(w.db, clerkId)).roleIds).toEqual(clerk.roleIds);
    expect((await getUser(w.db, supervisorId)).roleIds).toEqual([supervisorRoleId]);
    // A new user can't be created with it either (Bulk Import Users goes through createUser).
    await expectForbidden(
      importUserRow(w.db, supervisor, actorOf(supervisorId), {
        email: 'new@x.io',
        name: 'New Person',
        roleName: 'Strong',
        defaultWarehouseCode: 'MLT1',
      }),
      /The Strong role has permissions you don't have/,
    );
  });

  it('limits client grants on the editor’s own account and other users, including bulk imports', async () => {
    const scope = { warehouseIds: [w.warehouseId], clientIds: [w.clientId] };
    const editor = { ...supervisor, scope, viewScope: scope };
    const actor = actorOf(supervisorId);
    const reason = /You can only give access to clients you can access/;
    for (const id of [supervisorId, clerkId]) {
      const current = saveInputOf(await getUser(w.db, id));
      await updateUser(w.db, adminAuth(w), actorOf(w.userId), id, {
        ...current,
        allClients: false,
        clientIds: [w.clientId],
      });
      const scoped = saveInputOf(await getUser(w.db, id));
      await expectForbidden(
        updateUser(w.db, editor, actor, id, { ...scoped, allClients: true, clientIds: [] }),
        reason,
      );
      await expectForbidden(
        updateUser(w.db, editor, actor, id, { ...scoped, clientIds: [w.clientId, w.otherClientId] }),
        reason,
      );
      expect(await getUser(w.db, id)).toMatchObject({ allClients: false, clientIds: [w.clientId] });
    }
    await expectForbidden(
      importUserRow(w.db, editor, actor, {
        email: 'new@x.io',
        name: 'New Person',
        roleName: 'Floor',
        defaultWarehouseCode: 'MLT1',
      }),
      reason,
    );
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, editor, actor, clerkId, { ...clerk, firstName: 'Renamed' });
    expect(await getUser(w.db, clerkId)).toMatchObject({ firstName: 'Renamed', clientIds: [w.clientId] });
  });

  it.each(['legacy', 'core'])(
    'permits only name changes on a broader profile with %s roles',
    async (mode) => {
      const scope = { warehouseIds: [w.warehouseId], clientIds: [w.clientId] };
      const editor = { ...supervisor, scope, viewScope: scope };
      const actor = actorOf(supervisorId);
      const initial = saveInputOf(await getUser(w.db, clerkId));
      expect(initial.allClients).toBe(true);
      // Retained explicit links and an unrestricted profile both occur in the wizard.
      await updateUser(w.db, adminAuth(w), actorOf(w.userId), supervisorId, {
        ...saveInputOf(await getUser(w.db, supervisorId)),
        allClients: false,
        clientIds: [w.clientId, w.otherClientId],
      });
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', mode === 'core' ? 'wms' : '');
      try {
        for (const id of [clerkId, supervisorId]) {
          const stored = await getUser(w.db, id);
          const current = saveInputOf(stored);
          const credentials = () =>
            w.db
              .select({ id: account.id, updatedAt: account.updatedAt })
              .from(account)
              .where(eq(account.userId, id));
          const original = await credentials();
          expect(original).toHaveLength(1);
          await updateUser(w.db, editor, actor, id, { ...current, firstName: 'Renamed' });
          const renamed = saveInputOf(await getUser(w.db, id));
          expect(renamed).toEqual({ ...current, firstName: 'Renamed', version: stored.version + 1 });
          expect(await w.db.select({ name: user.name }).from(user).where(eq(user.id, id))).toEqual([
            { name: 'Renamed ' + current.lastName },
          ]);
          for (const patch of [
            { email: 'other@x.io' },
            { roleIds: [strongRoleId] },
            { isActive: false },
            { password: 'Local!Fixture78', confirmPassword: 'Local!Fixture78' },
            ...(id === clerkId ? [{ userType: 'Client' as const }] : []),
            { allClients: false, clientIds: [w.clientId], email: 'other@x.io' },
          ]) {
            await expectForbidden(
              updateUser(w.db, editor, actor, id, { ...renamed, ...patch }),
              /client access/,
            );
          }
          expect(saveInputOf(await getUser(w.db, id))).toEqual(renamed);
          expect(await credentials()).toEqual(original);
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('(c) still lets the supervisor edit someone who already holds a stronger role', async () => {
    const id = (
      await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
        email: 'strong@x.io',
        name: 'Strong Person',
        roleName: 'Strong',
        defaultWarehouseCode: 'MLT1',
      })
    ).entityId;
    const current = saveInputOf(await getUser(w.db, id));
    await updateUser(w.db, supervisor, actorOf(supervisorId), id, { ...current, firstName: 'Renamed' });
    expect((await getUser(w.db, id)).firstName).toBe('Renamed');
  });

  it('refuses to lift a restriction that applies to the actor', async () => {
    await w.db
      .update(schema.roles)
      .set({ restrictions: ['carrier_cost'] })
      .where(eq(schema.roles.id, supervisorRoleId));
    const restricted = {
      ...supervisor,
      ...(await loadPermissions(w.db, { id: supervisorId, role: 'operator' })),
    } as AuthContext;
    expect(restricted.restrictions).toEqual(['carrier_cost']);
    const result = await setRestrictions(w.db, restricted, actorOf(supervisorId), [supervisorRoleId], []);
    expect(result.succeeded).toEqual([]);
    expect(result.failed[0]?.code).toBe('FORBIDDEN');
    expect(result.failed[0]?.message).toBe(
      "You can't remove a restriction that applies to you: Carrier cost.",
    );
    expect((await getRole(w.db, supervisorRoleId)).restrictions).toEqual(['carrier_cost']);
  });

  it('a user with every permission can still create, edit, copy and assign any role', async () => {
    const admin = adminAuth(w);
    const everything = await createRole(
      w.db,
      admin,
      actorOf(w.userId),
      roleInput('Everything', PERMISSION_KEYS),
    );
    expect((await getRole(w.db, everything.id)).permissionCount).toBe(PERMISSION_KEYS.length);
    const before = await getRole(w.db, supervisorRoleId);
    await updateRole(
      w.db,
      admin,
      actorOf(w.userId),
      supervisorRoleId,
      roleInput(before.name, [...before.permissions, LACKING], before.version),
    );
    expect(await rolePermissionKeys(w.db, supervisorRoleId)).toContain(LACKING);
    const copy = await duplicateRole(w.db, admin, actorOf(w.userId), strongRoleId);
    expect(await rolePermissionKeys(w.db, copy.id)).toContain(LACKING);
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, admin, actorOf(w.userId), clerkId, { ...clerk, roleIds: [strongRoleId] });
    expect((await getUser(w.db, clerkId)).roleIds).toEqual([strongRoleId]);
  });

  it('an old role with removed permissions opens, counts and saves without them (OR-109)', async () => {
    const known = ['inventory.atp.view', 'settings.roles.view'];
    const old = await insertRole(w, 'Handheld crew', [...known, ...RETIRED_WMS_PERMISSIONS]);
    const role = await getRole(w.db, old);
    expect([...role.permissions].sort()).toEqual(known);
    expect(role.permissionCount).toBe(known.length);

    // A page opened before the change still sends them. A name that never existed is refused as before.
    const sent = roleInput(role.name, [...known, ...RETIRED_WMS_PERMISSIONS], role.version);
    const input = roleSchema.parse(sent);
    expect(input.permissions).toEqual(known);
    expect(roleSchema.safeParse({ ...sent, permissions: ['bogus.key.x'] }).success).toBe(false);
    await updateRole(w.db, adminAuth(w), actorOf(w.userId), old, input);
    const stored = await w.db
      .select({ permission: schema.rolePermissions.permission })
      .from(schema.rolePermissions)
      .where(eq(schema.rolePermissions.roleId, old));
    expect(stored.map((row) => row.permission).sort()).toEqual(known);
  });
});

describe('F-110: the default Supervisor can still assign Warehouse Clerk', () => {
  let w: World;
  beforeEach(async () => {
    w = await createWorld();
  });
  afterEach(() => w.close());

  it('holds every Warehouse Clerk and Viewer permission', () => {
    const manager = new Set(DEFAULT_ROLE_PERMISSIONS.manager);
    expect(DEFAULT_ROLE_PERMISSIONS.operator.filter((k) => !manager.has(k))).toEqual([]);
    expect(DEFAULT_ROLE_PERMISSIONS.viewer.filter((k) => !manager.has(k))).toEqual([]);
    expect(SUPERVISOR_CLERK_PERMISSIONS.every((k) => PERMISSION_KEYS.includes(k))).toBe(true);
    // Role, user and restriction management stay as they were.
    expect(manager.has('settings.roles.create')).toBe(true);
    expect(manager.has('settings.roles.edit')).toBe(true);
    expect(manager.has('settings.roles.manage_restrictions')).toBe(true);
  });

  it('assigns the built-in Warehouse Clerk role to a new and an existing user', async () => {
    const builtIn = async (key: 'manager' | 'operator', name: string) => {
      const id = (
        await w.db
          .insert(schema.roles)
          .values({ key, name, category: 'Operation', isSystem: true })
          .returning({ id: schema.roles.id })
      )[0].id;
      await w.db
        .insert(schema.rolePermissions)
        .values(DEFAULT_ROLE_PERMISSIONS[key].map((permission) => ({ roleId: id, permission })));
      return id;
    };
    await builtIn('manager', 'Supervisor');
    const clerkRoleId = await builtIn('operator', 'Warehouse Clerk');
    await insertRole(w, 'Floor', ['inventory.count_plans.view']);
    const supId = (
      await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
        email: 'sup@x.io',
        name: 'Sam Supervisor',
        roleName: 'Supervisor',
        defaultWarehouseCode: 'MLT1',
      })
    ).entityId;
    const existingId = (
      await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
        email: 'floor@x.io',
        name: 'Fran Floor',
        roleName: 'Floor',
        defaultWarehouseCode: 'MLT1',
      })
    ).entityId;
    const sup = {
      ...(await loadPermissions(w.db, { id: supId, role: 'manager' })),
      scope: scopeOf(w),
      viewScope: scopeOf(w),
      user: { id: supId, name: 'Sam Supervisor', email: 'sup@x.io', role: 'manager' },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;

    const created = await importUserRow(w.db, sup, actorOf(supId), {
      email: 'clerk@x.io',
      name: 'Casey Clerk',
      roleName: 'Warehouse Clerk',
      defaultWarehouseCode: 'MLT1',
    });
    expect((await getUser(w.db, created.entityId)).roleIds).toEqual([clerkRoleId]);
    const existing = saveInputOf(await getUser(w.db, existingId));
    await updateUser(w.db, sup, actorOf(supId), existingId, {
      ...existing,
      roleIds: [...existing.roleIds, clerkRoleId],
    });
    expect((await getUser(w.db, existingId)).roleIds).toContain(clerkRoleId);
  });
});

describe('F-110: tenant migration 0023 gives the built-in Supervisor the Clerk permissions', () => {
  const migration = TENANT_MIGRATIONS.find((m) => m.name === '0023_supervisor_clerk_permissions');
  let w: World;
  beforeEach(async () => {
    w = await createWorld();
  });
  afterEach(() => w.close());

  it('is registered between 0022 and 0024 and adds the same keys as the catalog', () => {
    expect(migration).toBeDefined();
    const names = TENANT_MIGRATIONS.map((entry) => entry.name);
    const start = names.indexOf('0022_plan_orders_shipped_at');
    expect(names.slice(start, start + 3)).toEqual([
      '0022_plan_orders_shipped_at',
      '0023_supervisor_clerk_permissions',
      '0024_export_policy',
    ]);
    expect(names.filter((name) => name === migration!.name)).toHaveLength(1);
    const keys = [...migration!.sql.matchAll(/\('([a-z_.]+)'\)/g)].map((m) => m[1]);
    // The shipped migration also added two keys that were removed from the catalog later (OR-109).
    expect(keys.filter((key) => !RETIRED_WMS_PERMISSIONS.includes(key))).toEqual(
      SUPERVISOR_CLERK_PERMISSIONS,
    );
    expect(keys).toHaveLength(5);
  });

  it('adds them to the built-in Supervisor only, and a second run adds nothing', async () => {
    const run = async () => {
      for (const statement of renderTenantMigration(migration!, 'wms'))
        await w.db.execute(sql.raw(statement));
    };
    const oldSupervisor = DEFAULT_ROLE_PERMISSIONS.manager.filter(
      (k) => !SUPERVISOR_CLERK_PERMISSIONS.includes(k),
    );
    // Before its seed the schema has no roles: nothing to do.
    await run();
    expect(await w.db.select().from(schema.rolePermissions)).toEqual([]);
    const managerId = (
      await w.db
        .insert(schema.roles)
        .values({ key: 'manager', name: 'Supervisor', category: 'Operation', isSystem: false })
        .returning({ id: schema.roles.id })
    )[0].id;
    await w.db
      .insert(schema.rolePermissions)
      .values(oldSupervisor.map((permission) => ({ roleId: managerId, permission })));
    const customId = await insertRole(w, 'Night Supervisor', oldSupervisor);
    // A `manager` role that is not the built-in one is left alone.
    await run();
    expect(await rolePermissionKeys(w.db, managerId)).toHaveLength(oldSupervisor.length);
    await w.db.update(schema.roles).set({ isSystem: true }).where(eq(schema.roles.id, managerId));
    await run();
    await run();
    const after = await rolePermissionKeys(w.db, managerId);
    expect(after).toHaveLength(oldSupervisor.length + SUPERVISOR_CLERK_PERMISSIONS.length);
    expect(new Set(after)).toEqual(new Set(DEFAULT_ROLE_PERMISSIONS.manager));
    expect(new Set(await rolePermissionKeys(w.db, customId))).toEqual(new Set(oldSupervisor));
  });
});

describe('F-110: a restricted user cannot shed a restriction through roles', () => {
  const LIFT = /^You can't remove a restriction that applies to you: Carrier cost\.$/;
  let w: World;
  let floorId: string;
  let restrictedFloorId: string;
  let leadRoleId: string;
  let leadId: string;
  let otherId: string;
  let lead: AuthContext;

  beforeEach(async () => {
    w = await createWorld();
    leadRoleId = await insertRole(w, 'Restricted Lead', SUPERVISOR_PERMS, ['carrier_cost']);
    floorId = await insertRole(w, 'Floor', ['inventory.count_plans.view']);
    restrictedFloorId = await insertRole(
      w,
      'Restricted Floor',
      ['inventory.count_plans.view'],
      ['carrier_cost'],
    );
    const add = async (email: string, name: string, roleName: string) =>
      (
        await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
          email,
          name,
          roleName,
          defaultWarehouseCode: 'MLT1',
        })
      ).entityId;
    leadId = await add('lead@x.io', 'Lee Lead', 'Restricted Lead');
    otherId = await add('other@x.io', 'Olive Other', 'Restricted Floor');
    lead = {
      ...(await loadPermissions(w.db, { id: leadId, role: 'operator' })),
      scope: scopeOf(w),
      viewScope: scopeOf(w),
      user: { id: leadId, name: 'Lee Lead', email: 'lead@x.io', role: 'operator' },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    expect(lead.restrictions).toEqual(['carrier_cost']);
  });
  afterEach(() => w.close());

  it("a new role starts with the creator's restrictions, and a copy adds them", async () => {
    const created = await createRole(
      w.db,
      lead,
      actorOf(leadId),
      roleInput('Lead Made', ['inventory.count_plans.view']),
    );
    expect((await getRole(w.db, created.id)).restrictions).toEqual(['carrier_cost']);
    const copy = await duplicateRole(w.db, lead, actorOf(leadId), floorId);
    expect((await getRole(w.db, copy.id)).restrictions).toEqual(['carrier_cost']);
  });

  it('refuses to swap their own restricted role for an unrestricted one', async () => {
    const self = saveInputOf(await getUser(w.db, leadId));
    await expectForbidden(
      updateUser(w.db, lead, actorOf(leadId), leadId, { ...self, roleIds: [floorId] }),
      LIFT,
    );
    expect((await getUser(w.db, leadId)).roleIds).toEqual([leadRoleId]);
  });

  it('refuses the same for another user, a new user and an import unassign', async () => {
    const other = saveInputOf(await getUser(w.db, otherId));
    await expectForbidden(
      updateUser(w.db, lead, actorOf(leadId), otherId, { ...other, roleIds: [floorId] }),
      LIFT,
    );
    await expectForbidden(
      importUserRow(w.db, lead, actorOf(leadId), {
        email: 'new@x.io',
        name: 'New Person',
        roleName: 'Floor',
        defaultWarehouseCode: 'MLT1',
      }),
      LIFT,
    );
    // Adding an unrestricted role while the restricted one stays is fine...
    await importUserLinkRow(w.db, lead, actorOf(leadId), 'role', {
      email: 'other@x.io',
      roleName: 'Floor',
      action: 'Assign',
    });
    expect(new Set((await getUser(w.db, otherId)).roleIds)).toEqual(new Set([restrictedFloorId, floorId]));
    // ...but taking the restricted one away is not.
    await expectForbidden(
      importUserLinkRow(w.db, lead, actorOf(leadId), 'role', {
        email: 'other@x.io',
        roleName: 'Restricted Floor',
        action: 'Unassign',
      }),
      LIFT,
    );
    expect(new Set((await getUser(w.db, otherId)).roleIds)).toEqual(new Set([restrictedFloorId, floorId]));
    // A new user who keeps the restriction is fine.
    const ok = await importUserRow(w.db, lead, actorOf(leadId), {
      email: 'kept@x.io',
      name: 'Kept Person',
      roleName: 'Restricted Floor',
      defaultWarehouseCode: 'MLT1',
    });
    expect((await getUser(w.db, ok.entityId)).roleIds).toEqual([restrictedFloorId]);
  });

  it('an actor without restrictions is unaffected', async () => {
    const admin = adminAuth(w);
    const created = await createRole(w.db, admin, actorOf(w.userId), roleInput('Admin Made', [LACKING]));
    expect((await getRole(w.db, created.id)).restrictions).toEqual([]);
    const copy = await duplicateRole(w.db, admin, actorOf(w.userId), floorId);
    expect((await getRole(w.db, copy.id)).restrictions).toEqual([]);
    const other = saveInputOf(await getUser(w.db, otherId));
    await updateUser(w.db, admin, actorOf(w.userId), otherId, { ...other, roleIds: [floorId] });
    expect((await getUser(w.db, otherId)).roleIds).toEqual([floorId]);
  });
});

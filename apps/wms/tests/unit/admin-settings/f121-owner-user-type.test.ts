/**
 * F-121: the Owner user type is the account owner, and Pulse reads it as a Pulse admin. Holding
 * `settings.users.edit` (the built in Supervisor) is not enough to hand it out: nobody changes their
 * own user type, and only the account owner (an Owner user, or an owner of the organization) may
 * make someone an owner or change an owner's type. Every write path goes through `createUser` and
 * `updateUser`: the Add user wizard, the Edit user drawer and the user imports.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { member } from '@kitstak/db/schema';
import type { AuthContext } from '@/server/auth/context';
import { AppError } from '@/server/api/errors';
import { warehouseOrgId } from '@/server/auth/credentials';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_KEYS } from '@/server/auth/permission-catalog';
import { loadPermissions } from '@/server/auth/permissions';
import {
  OWN_USER_TYPE_MESSAGE,
  OWNER_USER_TYPE_MESSAGE,
  orgRoleHoldsOwner,
} from '@/server/auth/user-type-guard';
import * as schema from '@/server/db/schema';
import { createUser, getUser, updateUser } from '@/server/repositories/users';
import { importUserRow, saveInputOf } from '@/server/repositories/users-import';
import { createWorld, type World } from '../foundation/domain/fixtures';

const scopeOf = (w: World) => ({ warehouseIds: [w.warehouseId], clientIds: 'all' as const });
const actorOf = (userId: string) => ({ userId, source: 'Web' });

const adminAuth = (w: World): AuthContext =>
  ({
    scope: scopeOf(w),
    viewScope: scopeOf(w),
    permissions: new Set(PERMISSION_KEYS),
    restrictions: [],
    roleKeys: ['admin'],
    user: { id: w.userId, name: 'Admin', email: 'admin@test.io', role: 'admin', userType: 'Operation' },
    context: { warehouseId: null, clientId: null },
  }) as unknown as AuthContext;

async function insertRole(
  w: World,
  key: string,
  name: string,
  permissions: readonly string[],
): Promise<string> {
  const id = (
    await w.db
      .insert(schema.roles)
      .values({ key, name, category: 'Operation' })
      .returning({ id: schema.roles.id })
  )[0].id;
  await w.db
    .insert(schema.rolePermissions)
    .values(permissions.map((permission) => ({ roleId: id, permission })));
  return id;
}

async function authOf(w: World, userId: string): Promise<AuthContext> {
  const row = (await w.db.select().from(schema.users).where(eq(schema.users.id, userId)))[0];
  const grant = await loadPermissions(w.db, { id: userId, role: row.role });
  return {
    ...grant,
    scope: scopeOf(w),
    viewScope: scopeOf(w),
    user: { id: userId, name: row.name, email: row.email, role: row.role, userType: row.userType },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
}

async function addUser(w: World, email: string, name: string, roleName: string): Promise<string> {
  return (
    await importUserRow(w.db, adminAuth(w), actorOf(w.userId), {
      email,
      name,
      roleName,
      defaultWarehouseCode: 'MLT1',
    })
  ).entityId;
}

const typeOf = async (w: World, id: string): Promise<string> => (await getUser(w.db, id)).userType;

async function expectRefused(run: Promise<unknown>, message: string): Promise<void> {
  const error = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe('FORBIDDEN');
  expect((error as AppError).status).toBe(403);
  expect((error as AppError).message).toBe(message);
  expect((error as AppError).fieldErrors).toEqual({ userType: [message] });
}

describe('F-121: only the account owner hands out the Owner user type', () => {
  let w: World;
  let supervisorId: string;
  let clerkId: string;
  let ownerId: string;
  let supervisor: AuthContext;

  beforeEach(async () => {
    w = await createWorld();
    await insertRole(w, 'manager', 'Supervisor', DEFAULT_ROLE_PERMISSIONS.manager);
    await insertRole(w, 'floor', 'Floor', ['inventory.count_plans.view']);
    supervisorId = await addUser(w, 'sup@x.io', 'Sam Supervisor', 'Supervisor');
    clerkId = await addUser(w, 'clerk@x.io', 'Casey Clerk', 'Floor');
    ownerId = await addUser(w, 'owner@x.io', 'Olive Owner', 'Floor');
    // The seeded account owner (the user screens never offer the type).
    await w.db.update(schema.users).set({ userType: 'Owner' }).where(eq(schema.users.id, ownerId));
    supervisor = await authOf(w, supervisorId);
    expect(supervisor.permissions.has('settings.users.edit')).toBe(true);
    expect(supervisor.permissions.has('settings.users.create')).toBe(true);
  });
  afterEach(() => w.close());

  it('refuses a Supervisor who sets their own user type to Owner', async () => {
    const self = saveInputOf(await getUser(w.db, supervisorId));
    await expectRefused(
      updateUser(w.db, supervisor, actorOf(supervisorId), supervisorId, { ...self, userType: 'Owner' }),
      OWN_USER_TYPE_MESSAGE,
    );
    expect(await typeOf(w, supervisorId)).toBe('Operation');
  });

  it("refuses a Supervisor who sets another user's type to Owner, or adds a new owner", async () => {
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await expectRefused(
      updateUser(w.db, supervisor, actorOf(supervisorId), clerkId, { ...clerk, userType: 'Owner' }),
      OWNER_USER_TYPE_MESSAGE,
    );
    expect(await typeOf(w, clerkId)).toBe('Operation');
    const password = 'Str0ng!Passw0rd';
    await expectRefused(
      createUser(w.db, supervisor, actorOf(supervisorId), {
        ...clerk,
        email: 'new-owner@x.io',
        userType: 'Owner',
        password,
        confirmPassword: password,
        version: undefined,
      }),
      OWNER_USER_TYPE_MESSAGE,
    );
    const created = await w.db.select().from(schema.users).where(eq(schema.users.email, 'new-owner@x.io'));
    expect(created).toHaveLength(0);
  });

  it("refuses a Supervisor who changes an owner's type, in the editor and through an import", async () => {
    const owner = saveInputOf(await getUser(w.db, ownerId));
    await expectRefused(
      updateUser(w.db, supervisor, actorOf(supervisorId), ownerId, { ...owner, userType: 'Operation' }),
      OWNER_USER_TYPE_MESSAGE,
    );
    // The import reads a blank type as Operation, so it would demote the owner.
    await expectRefused(
      importUserRow(w.db, supervisor, actorOf(supervisorId), { email: 'owner@x.io', name: 'Olive Owner' }),
      OWNER_USER_TYPE_MESSAGE,
    );
    expect(await typeOf(w, ownerId)).toBe('Owner');
  });

  it('still lets a Supervisor edit people and switch them between Operation and Client', async () => {
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, supervisor, actorOf(supervisorId), clerkId, {
      ...clerk,
      firstName: 'Cass',
      userType: 'Client',
    });
    expect(await typeOf(w, clerkId)).toBe('Client');
    // An edit of an owner that leaves the type alone is not a change of type.
    const owner = saveInputOf(await getUser(w.db, ownerId));
    await updateUser(w.db, supervisor, actorOf(supervisorId), ownerId, { ...owner, firstName: 'Liv' });
    expect(await getUser(w.db, ownerId)).toMatchObject({ firstName: 'Liv', userType: 'Owner' });
    // The supervisor's own edit keeps working while the type stays.
    const self = saveInputOf(await getUser(w.db, supervisorId));
    await updateUser(w.db, supervisor, actorOf(supervisorId), supervisorId, { ...self, firstName: 'Sammy' });
    expect(await typeOf(w, supervisorId)).toBe('Operation');
  });

  it('lets the account owner make someone an owner and change it back, but not their own type', async () => {
    const owner = await authOf(w, ownerId);
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, owner, actorOf(ownerId), clerkId, { ...clerk, userType: 'Owner' });
    expect(await typeOf(w, clerkId)).toBe('Owner');
    const promoted = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, owner, actorOf(ownerId), clerkId, { ...promoted, userType: 'Operation' });
    expect(await typeOf(w, clerkId)).toBe('Operation');
    const self = saveInputOf(await getUser(w.db, ownerId));
    await expectRefused(
      updateUser(w.db, owner, actorOf(ownerId), ownerId, { ...self, userType: 'Operation' }),
      OWN_USER_TYPE_MESSAGE,
    );
    expect(await typeOf(w, ownerId)).toBe('Owner');
  });

  it('counts an owner of the organization as the account owner, and a stale session type does not', async () => {
    const orgId = await warehouseOrgId(w.db);
    await w.db
      .update(member)
      .set({ role: 'owner' })
      .where(and(eq(member.organizationId, orgId), eq(member.userId, supervisorId)));
    const clerk = saveInputOf(await getUser(w.db, clerkId));
    await updateUser(w.db, supervisor, actorOf(supervisorId), clerkId, { ...clerk, userType: 'Owner' });
    expect(await typeOf(w, clerkId)).toBe('Owner');

    // A demoted owner whose session still says Owner is refused: the database decides.
    await w.db
      .update(member)
      .set({ role: 'warehouse' })
      .where(and(eq(member.organizationId, orgId), eq(member.userId, supervisorId)));
    const stale = { ...supervisor, user: { ...supervisor.user, userType: 'Owner' } } as AuthContext;
    const promoted = saveInputOf(await getUser(w.db, clerkId));
    await expectRefused(
      updateUser(w.db, stale, actorOf(supervisorId), clerkId, { ...promoted, userType: 'Operation' }),
      OWNER_USER_TYPE_MESSAGE,
    );
  });

  it('reads the organization role list the way Better Auth stores it', () => {
    expect(orgRoleHoldsOwner('owner')).toBe(true);
    expect(orgRoleHoldsOwner('member, owner')).toBe(true);
    expect(orgRoleHoldsOwner('deactivated:owner')).toBe(false);
    expect(orgRoleHoldsOwner('owner, deactivated:member')).toBe(false);
    expect(orgRoleHoldsOwner('warehouse')).toBe(false);
    expect(orgRoleHoldsOwner(null)).toBe(false);
  });
});

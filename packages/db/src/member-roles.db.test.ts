/**
 * The shared role tables against the live database (drizzle/0022_core_roles.sql): the constraints (one role per
 * row, scopes an object, ids of the row's app, a custom role of the same organization and app, no role twice),
 * the cascades (organization, role, person, leaving the organization), and the store end to end: what
 * loadAssignments returns, and every write refused by the grant rule (F-110) before anything is written.
 */
import { randomUUID } from 'node:crypto';
import { assignTemplate, type Grantor, type RoleAssignment, type Scopes } from '@kitstak/permissions';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRole,
  createCustomRole,
  getCustomRole,
  listMemberRoles,
  loadAssignments,
  removeRole,
  ROLE_DENIES_MAX,
  RoleStoreError,
  setRolePermissions,
  type Executor,
} from './member-roles';
import { createTestOrg, databaseReady, pgCode, type TestOrg } from './programs/test-support';

const ready = await databaseReady([
  'core.organization',
  'core.roles',
  'core.role_permissions',
  'core.member_roles',
]);

const grantorOf = (
  org: TestOrg,
  assignments: readonly RoleAssignment[],
  extra: Partial<Grantor> = {},
): Grantor => ({
  principal: { kind: 'session', userId: org.userId, orgId: org.orgId, assignments },
  orgOwnerOrAdmin: true,
  appOwner: false,
  freshSession: true,
  ...extra,
});

async function refusal(promise: Promise<unknown>): Promise<RoleStoreError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RoleStoreError);
  return error as RoleStoreError;
}

describe.skipIf(!ready)('core role tables (database)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: Grantor;

  beforeAll(async () => {
    org = await createTestOrg('roles');
    other = await createTestOrg('roles-other');
    owner = grantorOf(
      org,
      [
        assignTemplate('core.owner'),
        assignTemplate('ledger.owner'),
        assignTemplate('crew.owner'),
        assignTemplate('wms.admin'),
      ],
      { appOwner: true },
    );
  });
  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  const insertAssignment = (values: {
    org?: string;
    user?: string;
    app: string;
    template?: string | null;
    role?: string | null;
    scopes?: string;
  }) =>
    org.query(
      `insert into core.member_roles (org_id, user_id, app, template, role_id, scopes)
       values ($1, $2, $3, $4, $5, coalesce($6::jsonb, '{}'::jsonb)) returning id`,
      [
        values.org ?? org.orgId,
        values.user ?? org.userId,
        values.app,
        values.template ?? null,
        values.role ?? null,
        values.scopes ?? null,
      ],
    );
  const insertRole = async (orgId: string, app: string, label: string) =>
    (
      await org.query<{ id: string }>(
        'insert into core.roles (org_id, app, label) values ($1, $2, $3) returning id',
        [orgId, app, label],
      )
    )[0]!.id;
  /** The Postgres error code of a failed statement, or null when it succeeded. */
  const code = async (promise: Promise<unknown>): Promise<string | null> => {
    try {
      await promise;
      return null;
    } catch (error) {
      return pgCode(error) ?? 'unknown';
    }
  };

  describe('constraints', () => {
    it('holds exactly one of a template and a custom role', async () => {
      const user = await org.addUser('member');
      const role = await insertRole(org.orgId, 'ledger', `Both ${randomUUID()}`);
      expect(await code(insertAssignment({ user, app: 'ledger' }))).toBe('23514');
      expect(await code(insertAssignment({ user, app: 'ledger', template: 'ledger.viewer', role }))).toBe(
        '23514',
      );
      expect(await code(insertAssignment({ user, app: 'ledger', template: 'ledger.viewer' }))).toBeNull();
      expect(await code(insertAssignment({ user, app: 'ledger', role }))).toBeNull();
    });

    it('keeps scopes an object', async () => {
      const user = await org.addUser('member');
      for (const scopes of ['[]', '"all"', 'null', '1'])
        expect(await code(insertAssignment({ user, app: 'crew', template: 'crew.viewer', scopes }))).toBe(
          '23514',
        );
      expect(
        await code(
          insertAssignment({ user, app: 'crew', template: 'crew.viewer', scopes: '{"site":["a"]}' }),
        ),
      ).toBeNull();
    });

    it('keeps a template id in the row app and the app list closed', async () => {
      const user = await org.addUser('member');
      expect(await code(insertAssignment({ user, app: 'crew', template: 'ledger.viewer' }))).toBe('23514');
      expect(await code(insertAssignment({ user, app: 'portal', template: 'portal.viewer' }))).toBe('23514');
      expect(await code(insertRole(org.orgId, 'billing', 'Nope'))).toBe('23514');
      expect(
        await code(
          org.query(
            "insert into core.roles (org_id, app, label, based_on) values ($1, 'crew', 'X', 'ledger.viewer')",
            [org.orgId],
          ),
        ),
      ).toBe('23514');
    });

    it('refuses a custom role of another organization or another app', async () => {
      const user = await org.addUser('member');
      const foreign = await insertRole(other.orgId, 'ledger', `Foreign ${randomUUID()}`);
      const crewRole = await insertRole(org.orgId, 'crew', `Crew ${randomUUID()}`);
      expect(await code(insertAssignment({ user, app: 'ledger', role: foreign }))).toBe('23503');
      expect(await code(insertAssignment({ user, app: 'ledger', role: crewRole }))).toBe('23503');
    });

    it('never holds the same role twice for a person in an app', async () => {
      const user = await org.addUser('member');
      const role = await insertRole(org.orgId, 'ledger', `Twice ${randomUUID()}`);
      await insertAssignment({ user, app: 'ledger', template: 'ledger.viewer' });
      await insertAssignment({ user, app: 'ledger', role });
      expect(await code(insertAssignment({ user, app: 'ledger', template: 'ledger.viewer' }))).toBe('23505');
      expect(await code(insertAssignment({ user, app: 'ledger', role }))).toBe('23505');
    });

    it('keeps role labels unique per organization and app, ignoring case', async () => {
      const label = `Shift lead ${randomUUID().slice(0, 8)}`;
      await insertRole(org.orgId, 'crew', label);
      expect(await code(insertRole(org.orgId, 'crew', label.toUpperCase()))).toBe('23505');
      expect(await code(insertRole(org.orgId, 'pulse', label))).toBeNull();
      expect(await code(insertRole(other.orgId, 'crew', label))).toBeNull();
      expect(await code(insertRole(org.orgId, 'crew', ' padded '))).toBe('23514');
      expect(await code(insertRole(org.orgId, 'crew', ''))).toBe('23514');
    });

    it('checks the effect and the shape of a role permission', async () => {
      const role = await insertRole(org.orgId, 'wms', `Shapes ${randomUUID()}`);
      const add = (permission: string, effect: string) =>
        org.query('insert into core.role_permissions (role_id, permission, effect) values ($1, $2, $3)', [
          role,
          permission,
          effect,
        ]);
      expect(await code(add('wms.orders.read', 'allow'))).toBe('23514');
      expect(await code(add('wms.carrier_cost', 'grant'))).toBe('23514');
      expect(await code(add('wms.orders.read', 'deny'))).toBe('23514');
      expect(await code(add('wms.orders.read', 'grant'))).toBeNull();
      expect(await code(add('wms.carrier_cost', 'deny'))).toBeNull();
      expect(await code(add('wms.carrier_cost', 'deny'))).toBe('23505');
    });

    it('keeps RLS on and allows only the app guard policies in the active organization', async () => {
      const tables = ['member_roles', 'role_permissions', 'roles'];
      const secured = await org.query(
        `select relname from pg_class where relnamespace='core'::regnamespace
         and relrowsecurity and relname=any($1) order by relname`,
        [tables],
      );
      expect(secured.map((r) => r.relname)).toEqual(tables);
      const policies = await org.query(
        `select tablename,policyname,roles::text as grantees,cmd,coalesce(qual,with_check) as predicate
          from pg_policies where schemaname='core' and tablename=any($1)`,
        [tables],
      );
      const guards = await org.query(
        "select rolname from pg_roles where rolname in ('crew_app','pulse_app','ledger_app')",
      );
      const templates: Record<string, string[]> = {
        pulse: ['owner', 'admin', 'manager', 'supervisor', 'viewer', 'sees_money'],
        crew: ['owner', 'admin', 'payroll', 'supervisor', 'lead', 'viewer'],
        ledger: ['owner', 'admin', 'bookkeeper', 'approver', 'viewer', 'submitter', 'approves_bills'],
      };
      expect(policies).toHaveLength(guards.length * 5);
      for (const { rolname } of guards) {
        const app = rolname.split('_')[0];
        const grants = await org.query(
          `select table_name, privilege_type from information_schema.table_privileges
           where grantee=$1 and table_schema='core' and table_name=any($2)`,
          [rolname, tables],
        );
        expect(grants.map((g) => g.table_name + '.' + g.privilege_type).sort()).toEqual([
          'member_roles.DELETE',
          'member_roles.INSERT',
          'member_roles.SELECT',
          'role_permissions.SELECT',
          'roles.SELECT',
        ]);
        for (const [table, suffix, cmd] of [
          ['member_roles', 'member_role_read', 'SELECT'],
          ['roles', 'role_read', 'SELECT'],
          ['role_permissions', 'role_permission_read', 'SELECT'],
          ['member_roles', 'template_add', 'INSERT'],
          ['member_roles', 'template_revoke', 'DELETE'],
        ] as const) {
          const policy = policies.find((r) => r.tablename === table && r.policyname === app + '_' + suffix);
          expect(policy).toMatchObject({ cmd, grantees: '{' + rolname + '}' });
          const predicate = policy!.predicate;
          expect(predicate).toContain("app = '" + app + "'");
          expect(predicate).toContain("current_setting('" + app + ".org_id'::text, true)");
          expect(predicate).not.toMatch(/\bOR\b/i);
          if (table === 'role_permissions') expect(predicate).toContain('r.id = role_permissions.role_id');
          if (cmd !== 'SELECT') {
            expect(predicate).toContain('role_id IS NULL');
            expect(predicate).toContain('template = ANY');
            const permitted = Array.from(
              String(predicate)
                .split('template = ANY')[1]!
                .matchAll(/'([^']+)'/g),
              (m) => m[1],
            );
            expect(permitted.sort()).toEqual(templates[app]!.map((t) => app + '.' + t).sort());
          }
        }
      }
    });
  });

  describe('cascades', () => {
    it('removes every row with the organization', async () => {
      const gone = await createTestOrg('roles-gone');
      const role = await insertRole(gone.orgId, 'ledger', 'Gone');
      await gone.query(
        "insert into core.role_permissions (role_id, permission) values ($1, 'ledger.money.read')",
        [role],
      );
      await gone.query(
        "insert into core.member_roles (org_id, user_id, app, role_id) values ($1, $2, 'ledger', $3)",
        [gone.orgId, gone.userId, role],
      );
      await gone.query(
        "insert into core.member_roles (org_id, user_id, app, template) values ($1, $2, 'core', 'core.owner')",
        [gone.orgId, gone.userId],
      );
      await gone.destroy();
      const [left] = await org.query<{ roles: number; perms: number; members: number }>(
        `select (select count(*)::int from core.roles where org_id = $1) as roles,
                (select count(*)::int from core.role_permissions where role_id = $2) as perms,
                (select count(*)::int from core.member_roles where org_id = $1) as members`,
        [gone.orgId, role],
      );
      expect(left).toEqual({ roles: 0, perms: 0, members: 0 });
    });

    it('removes assignments with their role, and with the person', async () => {
      const user = await org.addUser('member');
      const role = await insertRole(org.orgId, 'ledger', `Cascade ${randomUUID()}`);
      await insertAssignment({ user, app: 'ledger', role });
      await insertAssignment({ user, app: 'ledger', template: 'ledger.viewer' });
      await org.query('delete from core.roles where id = $1', [role]);
      expect((await listMemberRoles(org.db, org.orgId, user)).map((r) => r.template)).toEqual([
        'ledger.viewer',
      ]);
      await org.query('delete from core."user" where id = $1', [user]);
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
    });

    it('removes a person assignments when they leave the organization, not when deactivated', async () => {
      const user = await org.addUser('member');
      await insertAssignment({ user, app: 'crew', template: 'crew.viewer' });
      await org.query(
        "update core.member set role = 'deactivated:member' where organization_id = $1 and user_id = $2",
        [org.orgId, user],
      );
      expect(await listMemberRoles(org.db, org.orgId, user)).toHaveLength(1);
      expect(await loadAssignments(org.db, { orgId: org.orgId, userId: user })).toEqual([]);
      await org.query('delete from core.member where organization_id = $1 and user_id = $2', [
        org.orgId,
        user,
      ]);
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
    });
  });

  describe('loadAssignments', () => {
    it('reads templates and custom roles with their scopes, and drops what the app may not hold', async () => {
      const user = await org.addUser('member');
      const role = await insertRole(org.orgId, 'wms', `Packer ${randomUUID()}`);
      for (const [permission, effect] of [
        ['wms.carrier_cost', 'deny'],
        ['crew.people.read', 'grant'],
        ['wms.no_such.thing', 'grant'],
      ] as const)
        await org.query(
          'insert into core.role_permissions (role_id, permission, effect) values ($1, $2, $3)',
          [role, permission, effect],
        );
      const [someWms] = assignTemplate('wms.viewer').permissions;
      await org.query('insert into core.role_permissions (role_id, permission) values ($1, $2)', [
        role,
        someWms,
      ]);
      await insertAssignment({ user, app: 'wms', role, scopes: '{"warehouse":["w1"],"client":"all"}' });
      await insertAssignment({ user, app: 'crew', template: 'crew.supervisor', scopes: '{"site":"all"}' });
      await insertAssignment({ user, app: 'ledger', template: 'ledger.retired' });
      await insertAssignment({ user, app: 'projects', template: 'projects.project_owner' });
      await insertAssignment({ user, app: 'core', template: 'core.member' });
      await insertAssignment({ user, app: 'ledger', template: 'ledger.viewer', scopes: '{"customer":[1]}' });

      const all = await loadAssignments(org.db, { orgId: org.orgId, userId: user });
      expect(all.map((a) => a.role)).toEqual([
        'core.member',
        'crew.supervisor',
        'ledger.viewer',
        'custom:' + role,
      ]);
      const custom = all.find((a) => a.role === 'custom:' + role)!;
      expect(custom).toEqual({
        app: 'wms',
        role: 'custom:' + role,
        permissions: [someWms],
        denies: ['wms.carrier_cost'],
        scopes: { warehouse: ['w1'], client: 'all' },
      });
      expect(all.find((a) => a.role === 'crew.supervisor')!.scopes).toEqual({ site: 'all' });
      expect(all.find((a) => a.role === 'ledger.viewer')!.scopes).toEqual({ customer: [] });
      expect(all.find((a) => a.role === 'core.member')!.scopes).toBeUndefined();
      for (const a of all) for (const p of a.permissions) expect(p.split('.')[0]).toBe(a.app);

      expect(
        (await loadAssignments(org.db, { orgId: org.orgId, userId: user, app: 'crew' })).map((a) => a.role),
      ).toEqual(['crew.supervisor']);
      expect(
        (await loadAssignments(org.db, { orgId: org.orgId, userId: user, app: 'portal' })).map((a) => a.role),
      ).toEqual(['core.member']);
      expect(await loadAssignments(org.db, { orgId: other.orgId, userId: user })).toEqual([]);
      expect(await loadAssignments(org.db, { orgId: 'nope', userId: user })).toEqual([]);
    });

    it('returns nothing for a person who is not a member of the organization', async () => {
      const stranger = await other.addUser('member');
      await insertAssignment({ user: stranger, app: 'core', template: 'core.member' });
      expect(await loadAssignments(org.db, { orgId: org.orgId, userId: stranger })).toEqual([]);
    });
  });

  describe('writes and the grant rule', () => {
    it('assigns, lists and removes a template role', async () => {
      const user = await org.addUser('member');
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'crew',
        template: 'crew.supervisor',
        scopes: { site: ['s1', 's1'] },
        grantor: owner,
      });
      expect(row).toMatchObject({
        app: 'crew',
        template: 'crew.supervisor',
        roleId: null,
        scopes: { site: ['s1'] },
      });
      expect(row.grantedBy).toBe(org.userId);
      const again = await refusal(
        assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'crew',
          template: 'crew.supervisor',
          grantor: owner,
        }),
      );
      expect(again.code).toBe('TAKEN');
      expect(await removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: owner })).toBe(true);
      expect(await removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: owner })).toBe(false);
    });

    it('refuses to grant what the grantor does not hold, and writes nothing', async () => {
      const user = await org.addUser('member');
      const bookkeeper = grantorOf(org, [assignTemplate('ledger.bookkeeper')]);
      const error = await refusal(
        assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'ledger',
          template: 'ledger.admin',
          grantor: bookkeeper,
        }),
      );
      expect(error.code).toBe('REFUSED');
      expect(error.refusal?.code).toBe('not_held');
      expect(error.message).toBe('You can only give permissions you have yourself.');
      const created = await refusal(
        createCustomRole(org.db, {
          orgId: org.orgId,
          app: 'ledger',
          label: 'Too much',
          permissions: ['ledger.periods.close'],
          grantor: bookkeeper,
        }),
      );
      expect(created.refusal?.code).toBe('not_held');
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
      const [{ n }] = (await org.query<{ n: number }>(
        "select count(*)::int as n from core.roles where org_id = $1 and label = 'Too much'",
        [org.orgId],
      )) as [{ n: number }];
      expect(n).toBe(0);
    });

    it('refuses a scope wider than the grantor reaches, and writes nothing', async () => {
      const user = await org.addUser('member');
      const supervisor = grantorOf(org, [assignTemplate('crew.supervisor', { site: ['site-a'] })]);
      for (const scopes of [{ site: 'all' as const }, { site: ['site-a', 'site-b'] }]) {
        const error = await refusal(
          assignRole(org.db, {
            orgId: org.orgId,
            userId: user,
            app: 'crew',
            template: 'crew.lead',
            scopes,
            grantor: supervisor,
          }),
        );
        expect(error.code).toBe('REFUSED');
        expect(error.message).toBe('You can only give a role where you have access yourself.');
      }
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'crew',
        template: 'crew.lead',
        scopes: { site: ['site-a'] },
        grantor: supervisor,
      });
      expect(row.scopes).toEqual({ site: ['site-a'] });
    });

    it('takes each permission from one assignment that covers every scope given', async () => {
      const user = await org.addUser('member');
      const assign = (grantor: Grantor, scopes: Scopes) =>
        assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'wms',
          template: 'wms.operator',
          scopes,
          grantor,
        });
      // A manager at one warehouse who is a viewer at every warehouse.
      const managerAtW1 = grantorOf(org, [
        assignTemplate('wms.manager', { warehouse: ['w1'], client: 'all' }),
        assignTemplate('wms.viewer', { warehouse: 'all', client: 'all' }),
      ]);
      // A manager at one warehouse for every client, and at every warehouse for one client.
      const split = grantorOf(org, [
        assignTemplate('wms.manager', { warehouse: ['w1'], client: 'all' }),
        assignTemplate('wms.manager', { warehouse: 'all', client: ['c1'] }),
      ]);
      for (const [grantor, scopes] of [
        [managerAtW1, { warehouse: 'all', client: 'all' }],
        [split, { warehouse: 'all', client: 'all' }],
        [split, { warehouse: ['w1', 'w2'], client: ['c1', 'c2'] }],
      ] as const) {
        const error = await refusal(assign(grantor, scopes));
        expect(error.code).toBe('REFUSED');
        expect(error.message).toBe('You can only give a role where you have access yourself.');
      }
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
      expect((await assign(split, { warehouse: 'all', client: ['c1'] })).scopes).toEqual({
        warehouse: 'all',
        client: ['c1'],
      });
    });

    it('refuses an edit that adds a permission a holder gets where the grantor does not reach', async () => {
      const supervisor = grantorOf(org, [assignTemplate('crew.supervisor', { site: ['site-a'] })]);
      const [leadPermission] = assignTemplate('crew.lead').permissions;
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'crew',
        label: `Holders ${randomUUID().slice(0, 8)}`,
        permissions: [],
        grantor: owner,
      });
      const atA = await org.addUser('member');
      const atB = await org.addUser('member');
      await assignRole(org.db, {
        orgId: org.orgId,
        userId: atA,
        app: 'crew',
        roleId: role.id,
        scopes: { site: ['site-a'] },
        grantor: owner,
      });
      const rowB = await assignRole(org.db, {
        orgId: org.orgId,
        userId: atB,
        app: 'crew',
        roleId: role.id,
        scopes: { site: ['site-b'] },
        grantor: owner,
      });
      const edit = (grantor: Grantor) =>
        setRolePermissions(org.db, {
          orgId: org.orgId,
          roleId: role.id,
          permissions: [leadPermission!],
          grantor,
        });
      const error = await refusal(edit(supervisor));
      expect(error.code).toBe('REFUSED');
      expect(error.message).toBe(
        'You can only change permissions of a role where you have them yourself, for everyone who holds it.',
      );
      expect((await getCustomRole(org.db, org.orgId, role.id))!.permissions).toEqual([]);
      // A deactivated holder still counts: the role comes back with them.
      await org.query(
        "update core.member set role = 'deactivated:member' where organization_id = $1 and user_id = $2",
        [org.orgId, atB],
      );
      expect((await refusal(edit(supervisor))).code).toBe('REFUSED');
      // Once the holder at site B is gone, the supervisor reaches every holder.
      expect(await removeRole(org.db, { orgId: org.orgId, id: rowB.id, grantor: owner })).toBe(true);
      expect((await edit(supervisor)).permissions).toEqual([leadPermission]);
    });

    it('refuses an edit that takes a permission away from a holder the grantor does not reach', async () => {
      const supervisor = grantorOf(org, [assignTemplate('crew.supervisor', { site: ['site-a'] })]);
      const [leadPermission] = assignTemplate('crew.lead').permissions;
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'crew',
        label: `Losing ${randomUUID().slice(0, 8)}`,
        permissions: [leadPermission!],
        grantor: owner,
      });
      const atB = await org.addUser('member');
      await assignRole(org.db, {
        orgId: org.orgId,
        userId: atB,
        app: 'crew',
        roleId: role.id,
        scopes: { site: ['site-b'] },
        grantor: owner,
      });
      const error = await refusal(
        setRolePermissions(org.db, {
          orgId: org.orgId,
          roleId: role.id,
          permissions: [],
          grantor: supervisor,
        }),
      );
      expect(error.code).toBe('REFUSED');
      expect((await getCustomRole(org.db, org.orgId, role.id))!.permissions).toEqual([leadPermission]);
      expect(
        (
          await setRolePermissions(org.db, {
            orgId: org.orgId,
            roleId: role.id,
            permissions: [],
            grantor: owner,
          })
        ).permissions,
      ).toEqual([]);
    });

    it('lets only the app owner take away a row the reader drops', async () => {
      const user = await org.addUser('member');
      const [{ id }] = (await org.query<{ id: string }>(
        "insert into core.member_roles (org_id, user_id, app, template) values ($1, $2, 'crew', 'crew.retired_role') returning id::text as id",
        [org.orgId, user],
      )) as [{ id: string }];
      const supervisor = grantorOf(org, [assignTemplate('crew.supervisor', { site: 'all' })]);
      const error = await refusal(removeRole(org.db, { orgId: org.orgId, id, grantor: supervisor }));
      expect(error.code).toBe('REFUSED');
      expect(error.message).toBe('You can only take away a role where you have access yourself.');
      expect(await removeRole(org.db, { orgId: org.orgId, id, grantor: owner })).toBe(true);
    });

    it('checks the cap on the whole set of restrictions a new role carries', async () => {
      const restricted = grantorOf(org, [
        { ...assignTemplate('crew.admin', { site: 'all' }), denies: ['crew.inherited_field'] },
      ]);
      const explicit = Array.from({ length: ROLE_DENIES_MAX }, (_, i) => `crew.field_${i}`);
      const error = await refusal(
        createCustomRole(org.db, {
          orgId: org.orgId,
          app: 'crew',
          label: `Capped ${randomUUID().slice(0, 8)}`,
          permissions: [],
          denies: explicit,
          grantor: restricted,
        }),
      );
      expect(error.code).toBe('INVALID');
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'crew',
        label: `Capped ${randomUUID().slice(0, 8)}`,
        permissions: [],
        denies: explicit.slice(1),
        grantor: restricted,
      });
      expect(role.denies).toContain('crew.inherited_field');
      expect(role.denies).toHaveLength(ROLE_DENIES_MAX);
    });

    it('refuses to take away a role the grantor does not reach', async () => {
      const user = await org.addUser('member');
      const supervisor = grantorOf(org, [assignTemplate('crew.supervisor', { site: ['site-a'] })]);
      const give = (scopes: Scopes) =>
        assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'crew',
          template: 'crew.lead',
          scopes,
          grantor: owner,
        });
      for (const scopes of [{ site: 'all' as const }, { site: ['site-a', 'site-b'] }]) {
        const row = await give(scopes);
        const error = await refusal(
          removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: supervisor }),
        );
        expect(error.code).toBe('REFUSED');
        expect(error.message).toBe('You can only take away a role where you have access yourself.');
        expect(await removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: owner })).toBe(true);
      }
      const reached = await give({ site: ['site-a'] });
      expect(await removeRole(org.db, { orgId: org.orgId, id: reached.id, grantor: supervisor })).toBe(true);
    });

    it('refuses every write by a grantor who is no longer an active member', async () => {
      const user = await org.addUser('member');
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'crew',
        label: `Gone grantor ${randomUUID().slice(0, 8)}`,
        permissions: [],
        grantor: owner,
      });
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'crew',
        template: 'crew.viewer',
        grantor: owner,
      });
      const leaver = await org.addUser('admin');
      const gone: Grantor = { ...owner, principal: { ...owner.principal, userId: leaver } };
      const writes = [
        () =>
          createCustomRole(org.db, {
            orgId: org.orgId,
            app: 'crew',
            label: `Never ${randomUUID().slice(0, 8)}`,
            permissions: [],
            grantor: gone,
          }),
        () =>
          setRolePermissions(org.db, { orgId: org.orgId, roleId: role.id, permissions: [], grantor: gone }),
        () =>
          assignRole(org.db, { orgId: org.orgId, userId: user, app: 'crew', roleId: role.id, grantor: gone }),
        () => removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: gone }),
      ];
      for (const memberRole of [' Deactivated:admin', null] as const) {
        if (memberRole === null)
          await org.query('delete from core.member where organization_id = $1 and user_id = $2', [
            org.orgId,
            leaver,
          ]);
        else
          await org.query('update core.member set role = $3 where organization_id = $1 and user_id = $2', [
            org.orgId,
            leaver,
            memberRole,
          ]);
        for (const write of writes) {
          const error = await refusal(write());
          expect(error.code).toBe('REFUSED');
          expect(error.message).toBe('You are no longer an active member of this organization.');
        }
      }
      expect((await listMemberRoles(org.db, org.orgId, user)).map((r) => r.template)).toEqual([
        'crew.viewer',
      ]);
    });

    it('reads a deactivated member with any case or spacing as deactivated', async () => {
      const user = await org.addUser('member');
      await insertAssignment({ user, app: 'crew', template: 'crew.viewer' });
      await org.query('update core.member set role = $3 where organization_id = $1 and user_id = $2', [
        org.orgId,
        user,
        '  DEACTIVATED:member',
      ]);
      expect(await loadAssignments(org.db, { orgId: org.orgId, userId: user })).toEqual([]);
      expect(
        (
          await refusal(
            assignRole(org.db, {
              orgId: org.orgId,
              userId: user,
              app: 'crew',
              template: 'crew.lead',
              grantor: owner,
            }),
          )
        ).code,
      ).toBe('NOT_FOUND');
    });

    it('lets only an owner give or take away an owner role', async () => {
      const user = await org.addUser('member');
      const admin = grantorOf(org, [assignTemplate('ledger.owner')], { appOwner: false });
      const error = await refusal(
        assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'ledger',
          template: 'ledger.owner',
          grantor: admin,
        }),
      );
      expect(error.refusal?.code).toBe('owner_only');
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'ledger',
        template: 'ledger.owner',
        grantor: owner,
      });
      expect(
        (await refusal(removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: admin }))).refusal?.code,
      ).toBe('owner_only');
      expect(await removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: owner })).toBe(true);
    });

    it('refuses sensitive grants without an owner or admin and a fresh session, and every token', async () => {
      const user = await org.addUser('member');
      const ask = (grantor: Grantor) =>
        refusal(
          assignRole(org.db, {
            orgId: org.orgId,
            userId: user,
            app: 'ledger',
            template: 'ledger.viewer',
            grantor,
          }),
        );
      expect((await ask({ ...owner, freshSession: false })).refusal?.code).toBe(
        'sensitive_needs_fresh_session',
      );
      expect((await ask({ ...owner, orgOwnerOrAdmin: false })).refusal?.code).toBe(
        'sensitive_needs_owner_or_admin',
      );
      const token: Grantor = {
        ...owner,
        principal: { ...owner.principal, kind: 'token', tokenAllows: [] } as Grantor['principal'],
      };
      expect((await ask(token)).refusal?.code).toBe('token');
      // A role with no sensitive permission needs neither.
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'ledger',
        template: 'ledger.submitter',
        grantor: { ...owner, freshSession: false, orgOwnerOrAdmin: false },
      });
      expect(row.template).toBe('ledger.submitter');
    });

    it('finds nothing for a grantor of another organization or a person outside it', async () => {
      const user = await org.addUser('member');
      const outsider = grantorOf(other, [assignTemplate('ledger.owner')], { appOwner: true });
      expect(
        (
          await refusal(
            assignRole(org.db, {
              orgId: org.orgId,
              userId: user,
              app: 'ledger',
              template: 'ledger.viewer',
              grantor: outsider,
            }),
          )
        ).code,
      ).toBe('NOT_FOUND');
      const stranger = await other.addUser('member');
      expect(
        (
          await refusal(
            assignRole(org.db, {
              orgId: org.orgId,
              userId: stranger,
              app: 'ledger',
              template: 'ledger.viewer',
              grantor: owner,
            }),
          )
        ).code,
      ).toBe('NOT_FOUND');
    });

    it('refuses an unknown, record or cross app template, and a custom role of another app', async () => {
      const user = await org.addUser('member');
      for (const [app, template] of [
        ['ledger', 'ledger.nope'],
        ['projects', 'projects.project_owner'],
        ['crew', 'ledger.viewer'],
      ] as const)
        expect(
          (
            await refusal(
              assignRole(org.db, { orgId: org.orgId, userId: user, app, template, grantor: owner }),
            )
          ).code,
        ).toBe('INVALID');
      const crewRole = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'crew',
        label: `Crew only ${randomUUID().slice(0, 8)}`,
        permissions: [],
        grantor: owner,
      });
      expect(
        (
          await refusal(
            assignRole(org.db, {
              orgId: org.orgId,
              userId: user,
              app: 'ledger',
              roleId: crewRole.id,
              grantor: owner,
            }),
          )
        ).code,
      ).toBe('NOT_FOUND');
    });

    it('makes, edits and assigns a custom role end to end', async () => {
      const user = await org.addUser('member');
      const label = `Night bookkeeper ${randomUUID().slice(0, 8)}`;
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'ledger',
        label: `  ${label}  `,
        basedOn: 'ledger.bookkeeper',
        permissions: ['ledger.invoices.write', 'ledger.money.read', 'ledger.money.read'],
        grantor: owner,
      });
      expect(role).toMatchObject({
        app: 'ledger',
        label,
        basedOn: 'ledger.bookkeeper',
        permissions: ['ledger.invoices.write', 'ledger.money.read'],
        denies: [],
        createdBy: org.userId,
      });
      expect(
        (
          await refusal(
            createCustomRole(org.db, {
              orgId: org.orgId,
              app: 'ledger',
              label: label.toLowerCase(),
              permissions: [],
              grantor: owner,
            }),
          )
        ).code,
      ).toBe('TAKEN');
      expect(
        (
          await refusal(
            createCustomRole(org.db, {
              orgId: org.orgId,
              app: 'ledger',
              label: 'Bad',
              permissions: ['crew.people.read'],
              grantor: owner,
            }),
          )
        ).code,
      ).toBe('INVALID');

      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'ledger',
        roleId: role.id,
        grantor: owner,
      });
      expect(row.roleId).toBe(role.id);
      const edited = await setRolePermissions(org.db, {
        orgId: org.orgId,
        roleId: role.id,
        permissions: ['ledger.money.read', 'ledger.payments.record'],
        grantor: owner,
      });
      expect(edited.permissions).toEqual(['ledger.money.read', 'ledger.payments.record']);
      expect(await loadAssignments(org.db, { orgId: org.orgId, userId: user, app: 'ledger' })).toEqual([
        {
          app: 'ledger',
          role: 'custom:' + role.id,
          permissions: ['ledger.money.read', 'ledger.payments.record'],
        },
      ]);
      expect(await getCustomRole(org.db, other.orgId, role.id)).toBeNull();
      const outsider = grantorOf(other, [assignTemplate('ledger.owner')], { appOwner: true });
      expect(
        (
          await refusal(
            setRolePermissions(org.db, {
              orgId: other.orgId,
              roleId: role.id,
              permissions: [],
              grantor: outsider,
            }),
          )
        ).code,
      ).toBe('NOT_FOUND');
    });

    it('lets an edit gain only what the grantor holds (own role included)', async () => {
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'ledger',
        label: `Mine ${randomUUID().slice(0, 8)}`,
        permissions: ['ledger.expenses.submit'],
        grantor: owner,
      });
      const holder = grantorOf(org, [
        { app: 'ledger', role: 'custom:' + role.id, permissions: role.permissions },
      ]);
      const error = await refusal(
        setRolePermissions(org.db, {
          orgId: org.orgId,
          roleId: role.id,
          permissions: ['ledger.expenses.submit', 'ledger.periods.close'],
          grantor: holder,
        }),
      );
      expect(error.refusal).toEqual({ code: 'not_held', permissions: ['ledger.periods.close'] });
      expect((await getCustomRole(org.db, org.orgId, role.id))!.permissions).toEqual([
        'ledger.expenses.submit',
      ]);
      // Dropping a permission is always allowed.
      expect(
        (
          await setRolePermissions(org.db, {
            orgId: org.orgId,
            roleId: role.id,
            permissions: [],
            grantor: holder,
          })
        ).permissions,
      ).toEqual([]);
    });

    it('carries the creator restrictions and never lets a restricted grantor lift one', async () => {
      const restricted = grantorOf(org, [{ ...assignTemplate('wms.admin'), denies: ['wms.carrier_cost'] }]);
      const [somePermission] = assignTemplate('wms.viewer').permissions;
      const role = await createCustomRole(org.db, {
        orgId: org.orgId,
        app: 'wms',
        label: `Restricted ${randomUUID().slice(0, 8)}`,
        permissions: [somePermission!],
        denies: ['wms.rate_shopping_data'],
        grantor: restricted,
      });
      expect(role.denies).toEqual(['wms.carrier_cost', 'wms.rate_shopping_data']);
      const lift = await refusal(
        setRolePermissions(org.db, {
          orgId: org.orgId,
          roleId: role.id,
          permissions: role.permissions,
          denies: ['wms.rate_shopping_data'],
          grantor: restricted,
        }),
      );
      expect(lift.refusal).toEqual({ code: 'restriction_held', denies: ['wms.carrier_cost'] });
      // An unrestricted grantor may lift it.
      const lifted = await setRolePermissions(org.db, {
        orgId: org.orgId,
        roleId: role.id,
        permissions: role.permissions,
        denies: [],
        grantor: owner,
      });
      expect(lifted.denies).toEqual([]);

      // Removing the only role that restricts a person is lifting the restriction too.
      const user = await org.addUser('member');
      const again = await setRolePermissions(org.db, {
        orgId: org.orgId,
        roleId: role.id,
        permissions: role.permissions,
        denies: ['wms.carrier_cost'],
        grantor: owner,
      });
      expect(again.denies).toEqual(['wms.carrier_cost']);
      const row = await assignRole(org.db, {
        orgId: org.orgId,
        userId: user,
        app: 'wms',
        roleId: role.id,
        grantor: restricted,
      });
      expect(
        (await refusal(removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: restricted }))).refusal,
      ).toEqual({
        code: 'restriction_held',
        denies: ['wms.carrier_cost'],
      });
      expect(await removeRole(org.db, { orgId: org.orgId, id: row.id, grantor: owner })).toBe(true);
    });
  });

  describe('concurrent writes', () => {
    const dialect = new PgDialect();
    /**
     * An executor whose transactions wait at a shared barrier right after their first locking read of
     * core.member_roles, until both have arrived or a short timeout passes. Two removals that each lock their own
     * row first would both arrive, then wait on each other's row.
     */
    function barrierExecutor(): Executor {
      let arrived = 0;
      let release: () => void = () => undefined;
      const allIn = new Promise<void>((resolve) => (release = resolve));
      const wait = async () => {
        arrived += 1;
        if (arrived >= 2) release();
        await Promise.race([allIn, new Promise((resolve) => setTimeout(resolve, 500))]);
      };
      const wrap = (tx: Executor): Executor => {
        let waited = false;
        return {
          execute: async (query: SQL) => {
            const result = await tx.execute(query);
            const text = dialect.sqlToQuery(query).sql;
            if (!waited && text.includes('core.member_roles') && text.includes('FOR UPDATE')) {
              waited = true;
              await wait();
            }
            return result;
          },
          transaction: (fn) => tx.transaction((inner) => fn(wrap(inner))),
        };
      };
      return {
        execute: (q) => org.db.execute(q),
        transaction: (fn) => org.db.transaction((tx) => fn(wrap(tx))),
      };
    }

    it('removes two roles of one person at the same time without a deadlock', async () => {
      const user = await org.addUser('member');
      const give = (template: string) =>
        assignRole(org.db, { orgId: org.orgId, userId: user, app: 'crew', template, grantor: owner });
      const first = await give('crew.viewer');
      const second = await give('crew.lead');
      const db = barrierExecutor();
      const results = await Promise.allSettled([
        removeRole(db, { orgId: org.orgId, id: first.id, grantor: owner }),
        removeRole(db, { orgId: org.orgId, id: second.id, grantor: owner }),
      ]);
      expect(results).toEqual([
        { status: 'fulfilled', value: true },
        { status: 'fulfilled', value: true },
      ]);
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
    });

    it('never leaves a role behind for a person removed from the organization at the same time', async () => {
      const user = await org.addUser('member');
      const client = await org.pool.connect();
      try {
        await client.query('begin');
        // The removal runs its cleanup trigger now and commits only after the assignment has started.
        await client.query('delete from core.member where organization_id = $1 and user_id = $2', [
          org.orgId,
          user,
        ]);
        const assigning = assignRole(org.db, {
          orgId: org.orgId,
          userId: user,
          app: 'crew',
          template: 'crew.viewer',
          grantor: owner,
        }).then(
          (row) => row,
          (e: unknown) => e,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await client.query('commit');
        const outcome = await assigning;
        expect(outcome).toBeInstanceOf(RoleStoreError);
        expect((outcome as RoleStoreError).code).toBe('NOT_FOUND');
      } finally {
        client.release();
      }
      expect(await listMemberRoles(org.db, org.orgId, user)).toEqual([]);
    });
  });
});

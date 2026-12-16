import { randomUUID } from 'node:crypto';
import { assignTemplate, authorize, unscopedAssignments, type Grantor } from '@kitstak/permissions';
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { assignRole, createCustomRole, removeRole, resolveAppAssignments } from './member-roles';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

// Exercise both the persisted assignment boundary and the production decision function.
// Portal permissions and templates are stored under Core.
const cases = [
  ['portal', 'core.owner', 'portal.setup.manage', 'customer'],
  ['crm', 'crm.owner', 'crm.audit.read', 'board'],
  ['wms', 'wms.admin', 'wms.add_ons.view', 'warehouse'],
  ['projects', 'projects.owner', 'projects.members.read', 'project'],
  ['pulse', 'pulse.owner', 'pulse.days.review', 'site'],
  ['crew', 'crew.owner', 'crew.attendance.read', 'site'],
  ['ledger', 'ledger.owner', 'ledger.balances.read', 'customer'],
] as const;

const ready = await databaseReady(['core.roles', 'core.role_permissions', 'core.member_roles']);
describe.skipIf(!ready)('Core role adoption', () => {
  let org: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg('role-regression');
  });
  afterAll(async () => {
    await org?.destroy();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('combines custom warehouse grants without extending edit rights or losing carrier cost restrictions', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    const { db, orgId } = org;
    const userId = await org.addUser('member');
    const input = { orgId, userId, app: 'wms' } as const;
    const grantor: Grantor = {
      principal: {
        kind: 'session',
        orgId,
        userId: org.userId,
        assignments: [assignTemplate('wms.admin', { warehouse: 'all', client: 'all' })],
      },
      orgOwnerOrAdmin: true,
      appOwner: true,
      freshSession: true,
    };
    const view = 'wms.shipment_orders.view';
    const edit = 'wms.shipment_orders.edit';
    const deny = 'wms.carrier_cost';
    const grant = async (warehouse: string, label: string, permissions: string[], denies: string[]) => {
      const role = await createCustomRole(db, { orgId, app: 'wms', label, permissions, denies, grantor });
      return assignRole(db, {
        ...input,
        grantor,
        roleId: role.id,
        scopes: { warehouse: [warehouse], client: 'all' },
      });
    };
    const north = randomUUID();
    const south = randomUUID();
    await grant(north, 'Shipment reader', [view], []);
    const editor = await grant(south, 'Restricted shipment editor', [view, edit], [deny]);
    const decide = async (warehouse: string, permission: string) =>
      authorize(
        { kind: 'session', userId, orgId, assignments: await resolveAppAssignments(db, input, []) },
        permission,
        { orgId, scope: { warehouse } },
        { entitlements: 'gated' },
      );
    for (const id of [north, south])
      expect(await decide(id, view)).toMatchObject({ allow: true, denies: [deny] });
    expect(await decide(north, edit)).toMatchObject({ allow: false, status: 404, layer: 'scope' });
    expect(await decide(south, edit)).toMatchObject({ allow: true });
    await removeRole(db, { orgId, id: editor.id, grantor });
    expect(await decide(north, view)).toMatchObject({ allow: true, denies: [] });
    expect(await decide(south, view)).toMatchObject({ allow: false, status: 404, layer: 'scope' });
    expect(await decide(south, edit)).toMatchObject({ allow: false, status: 403, layer: 'permission' });
  });

  for (const [app, template, permission, dimension] of cases) {
    it(
      app + ' enforces scoped roles and revokes on the next lookup without restoring old rights',
      async () => {
        const { db, orgId } = org;
        const userId = await org.addUser('member');
        const input = { app, orgId, userId };
        const owner = assignTemplate(template, { [dimension]: 'all' });
        const grantor: Grantor = {
          principal: { kind: 'session', orgId, userId: org.userId, assignments: [owner] },
          orgOwnerOrAdmin: true,
          appOwner: true,
          freshSession: true,
        };
        const read = () => resolveAppAssignments(db, input, [owner]);
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
        expect(await read()).toEqual([owner]);
        vi.stubEnv('KITSTAK_CORE_ROLE_APPS', owner.app);
        expect(await read()).toEqual([]);

        const deny = owner.app + '.cost';
        const custom = await createCustomRole(db, {
          orgId,
          app,
          label: 'Scoped custom',
          permissions: [permission],
          denies: [deny],
          grantor,
        });
        const a = randomUUID();
        const b = randomUUID();
        const role = await assignRole(db, {
          ...input,
          grantor,
          roleId: custom.id,
          scopes: { [dimension]: [a] },
        });
        const second = await assignRole(db, { ...input, grantor, template, scopes: { [dimension]: [b] } });
        const decide = async (id: string | null, recordOrg = orgId) =>
          authorize(
            { kind: 'session', userId, orgId, assignments: await read() },
            permission,
            {
              orgId: recordOrg,
              scope: { [dimension]: id },
            },
            { entitlements: 'gated' },
          );

        expect(await read()).toHaveLength(2);
        expect(unscopedAssignments(await read()).flatMap((r) => r.permissions)).toEqual([]);
        for (const id of [a, b]) expect(await decide(id)).toMatchObject({ allow: true, denies: [deny] });
        for (const id of [null, randomUUID()])
          expect(await decide(id)).toMatchObject({ allow: false, status: 404, layer: 'scope' });
        expect(await decide(a, randomUUID())).toMatchObject({ allow: false, status: 404, layer: 'tenant' });
        expect(await removeRole(db, { orgId, id: role.id, grantor })).toBe(true);
        expect(await decide(a)).toMatchObject({ allow: false, status: 404 });
        expect(await decide(b)).toMatchObject({ allow: true, denies: [] });
        await org.query(
          "update core.member set role = 'deactivated:member' where organization_id = $1 and user_id = $2",
          [orgId, userId],
        );
        expect(await decide(b)).toMatchObject({ allow: false, status: 403 });
        await org.query(
          "update core.member set role = 'member' where organization_id = $1 and user_id = $2",
          [orgId, userId],
        );
        expect(await decide(b)).toMatchObject({ allow: true });
        expect(await removeRole(db, { orgId, id: second.id, grantor })).toBe(true);
        expect(await read()).toEqual([]);
        expect(await decide(b)).toMatchObject({ allow: false, status: 403 });
      },
    );
  }
});

it.skipIf(!ready)('T-08 Core cannot revoke the last active global warehouse administrator', async () => {
  const org = await createTestOrg('wms-last-admin');
  const { orgId, db } = org;
  try {
    const admin = await org.addUser('member');
    const scoped = await org.addUser('member');
    const dormant = await org.addUser('admin, Deactivated:owner');
    const global = { warehouse: 'all', client: 'all' } as const;
    const grantor: Grantor = {
      principal: {
        kind: 'session',
        orgId,
        userId: org.userId,
        assignments: [assignTemplate('wms.admin', global)],
      },
      orgOwnerOrAdmin: true,
      appOwner: false,
      freshSession: true,
    };
    const grant = async (userId: string, scopes: object) => {
      const [row] = await org.query<{ id: string }>(
        `insert into core.member_roles(org_id,user_id,app,template,scopes)
          values ($1,$2,'wms','wms.admin',$3) returning id`,
        [orgId, userId, JSON.stringify(scopes)],
      );
      return row!.id;
    };
    await org.query("insert into core.role_cutover(org_id,app) values ($1,'wms')", [orgId]);
    const id = await grant(admin, global);
    await grant(dormant, global);
    const restricted = await grant(scoped, { ...global, client: ['one'] });
    const remove = (id: string) => removeRole(db, { orgId, id, grantor });
    await expect(remove(id)).rejects.toMatchObject({
      code: 'REFUSED',
      message: 'Keep at least one active warehouse administrator.',
    });
    expect(await remove(restricted)).toBe(true);
    await grant(scoped, global);
    expect(await remove(id)).toBe(true);
  } finally {
    await org.destroy();
  }
});

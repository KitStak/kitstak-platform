import { assignTemplate, type Grantor } from '@kitstak/permissions';
import { expect, it, vi } from 'vitest';
import {
  assignRole,
  canChangeMembership,
  canDelegateInheritedRoles,
  createCustomRole,
  listMemberRoles,
  loadAssignments,
  replaceAppTemplate,
  setRolePermissions,
} from './member-roles';
import { createTestOrg, databaseReady, type TestOrg } from './programs/test-support';

const ready = await databaseReady(['core.member_roles', 'core.role_cutover']);
const deny = 'wms.carrier_cost';
const scopes = { warehouse: 'all', client: 'all' } as const;
const refused = { code: 'REFUSED', refusal: { code: 'restriction_held', denies: [deny] } };

function grantorFor(org: TestOrg): Grantor {
  return {
    principal: {
      kind: 'session',
      orgId: org.orgId,
      userId: org.userId,
      assignments: [
        assignTemplate('wms.admin', scopes),
        assignTemplate('projects.owner', { project: 'all' }),
        assignTemplate('ledger.owner'),
      ],
    },
    orgOwnerOrAdmin: true,
    appOwner: true,
    freshSession: true,
  };
}

it.skipIf(!ready)(
  'T-08 a fresh restricted administrator cannot assign weaker templates or custom grants, even over a separate deny',
  async () => {
    const org = await createTestOrg('grant-restriction');
    const { db, orgId } = org;
    try {
      const userId = await org.addUser('member');
      const owner = grantorFor(org);
      const grantor: Grantor = {
        ...owner,
        appOwner: false,
        principal: {
          ...owner.principal,
          assignments: [
            ...owner.principal.assignments,
            {
              app: 'wms',
              role: 'custom:deny',
              permissions: [],
              denies: [deny],
              scopes: { warehouse: ['east'] },
            },
          ],
        },
      };
      const target = { orgId, userId, app: 'wms', scopes, grantor } as const;
      const [view, other] = assignTemplate('wms.viewer').permissions;
      const weak = await createCustomRole(db, {
        ...target,
        grantor: owner,
        label: 'Unrestricted',
        permissions: [view!],
      });
      const assignWeak = () => assignRole(db, { ...target, roleId: weak.id });
      await expect(assignRole(db, { ...target, template: 'wms.viewer' })).rejects.toMatchObject(refused);
      await expect(assignWeak()).rejects.toMatchObject(refused);
      expect(await listMemberRoles(db, orgId, userId)).toEqual([]);

      const strong = await createCustomRole(db, {
        ...target,
        label: 'Inherited deny',
        permissions: [view!],
        denies: ['wms.rate_shopping_data'],
      });
      await assignRole(db, { ...target, roleId: strong.id });
      await expect(assignWeak()).rejects.toMatchObject(refused);
      expect(await loadAssignments(db, target)).toMatchObject([{ denies: [deny, 'wms.rate_shopping_data'] }]);

      // An edit that grants permissions to every holder must preserve the same restrictions.
      await assignRole(db, { ...target, grantor: owner, roleId: weak.id });
      const edit = { orgId, roleId: weak.id, grantor };
      await expect(setRolePermissions(db, { ...edit, permissions: [view!, other!] })).rejects.toMatchObject(
        refused,
      );
      expect((await setRolePermissions(db, { ...edit, permissions: [] })).permissions).toEqual([]);
      expect(
        (await setRolePermissions(db, { ...edit, permissions: [other!], denies: [deny] })).denies,
      ).toEqual([deny]);
    } finally {
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 reactivation checks all restored field denies, including a separate backfill restriction',
  async () => {
    const org = await createTestOrg('reactivate-deny');
    const { orgId, userId: actorId, db } = org;
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
      const targetId = await org.addUser('member');
      const base = { orgId, app: 'wms', scopes, grantor: grantorFor(org) } as const;
      const mask = await createCustomRole(db, { ...base, label: 'Mask', permissions: [], denies: [deny] });
      await assignRole(db, { ...base, userId: actorId, template: 'wms.admin' });
      await assignRole(db, { ...base, userId: actorId, roleId: mask.id, scopes: { warehouse: ['east'] } });
      await assignRole(db, { ...base, userId: targetId, template: 'wms.viewer' });
      const change = (action: 'activate' | 'deactivate') =>
        canChangeMembership(db, { orgId, actorId, targetId, action, signedInAt: new Date() });
      expect(await change('deactivate')).toBe(true);
      await org.query(
        "update core.member set role='deactivated:member' where organization_id=$1 and user_id=$2",
        [orgId, targetId],
      );
      expect(await change('activate')).toBe(false);
      await org.query("insert into core.member_roles(org_id,user_id,app,role_id) values($1,$2,'wms',$3)", [
        orgId,
        targetId,
        mask.id,
      ]);
      expect(await change('activate')).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);

it.skipIf(!ready)(
  'T-08 inherited invite templates and app editors check scoped denies and allow pure revocation',
  async () => {
    const org = await createTestOrg('inherited-deny');
    const { orgId, userId: actorId, db } = org;
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects,ledger');
      const targetId = await org.addUser('member');
      const actor = { orgId, userId: actorId, actorKind: 'user', signedInAt: new Date() };
      const edit = (role: string) =>
        db.transaction((tx) => replaceAppTemplate(tx, actor, 'ledger', targetId, role));
      const invite = () =>
        canDelegateInheritedRoles(db, {
          orgId,
          actorId,
          previous: [],
          next: ['member'],
          orgOwnerOrAdmin: true,
          signedInAt: new Date(),
        });
      await org.query("insert into core.role_cutover(org_id,app) values ($1,'projects')", [orgId]);
      const base = { orgId, userId: actorId, grantor: grantorFor(org) };
      await assignRole(db, {
        ...base,
        app: 'projects',
        template: 'projects.owner',
        scopes: { project: 'all' },
      });
      await assignRole(db, { ...base, app: 'ledger', template: 'ledger.owner' });
      expect(await invite()).toBe(true);
      await edit('bookkeeper');
      const approvals = (canApproveBills: boolean) =>
        db.transaction((tx) =>
          replaceAppTemplate(tx, actor, 'ledger', targetId, 'bookkeeper', {
            addOnOnly: true,
            canApproveBills,
          }),
        );
      await approvals(true);
      for (const app of ['ledger', 'projects'] as const) {
        const mask = await createCustomRole(db, {
          ...base,
          app,
          label: 'Hide costs',
          permissions: [],
          denies: [app + '.cost'],
        });
        await assignRole(db, { ...base, app, roleId: mask.id, scopes: { site: ['east'] } });
      }
      expect(await invite()).toBe(false);
      await approvals(false);
      expect(await loadAssignments(db, { orgId, userId: targetId, app: 'ledger' })).toMatchObject([
        { role: 'ledger.bookkeeper' },
      ]);
      await expect(approvals(true)).rejects.toMatchObject({
        code: 'REFUSED',
        refusal: { code: 'restriction_held', denies: ['ledger.cost'] },
      });
      await expect(edit('viewer')).rejects.toMatchObject({
        code: 'REFUSED',
        refusal: { code: 'restriction_held', denies: ['ledger.cost'] },
      });
      await edit('none');
      expect(await loadAssignments(db, { orgId, userId: targetId, app: 'ledger' })).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);

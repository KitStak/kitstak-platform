import 'server-only';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  assignRole,
  createCustomRole,
  loadAssignments,
  removeRole,
  ROLE_APPS,
  usesCoreRoles,
  type RoleApp,
} from '@kitstak/db/member-roles';
import {
  effectivePermissions,
  getTemplate,
  homeApp,
  unscopedAssignments,
  type Grantor,
  type Scopes,
} from '@kitstak/permissions';
import { portalGrant } from './portal-permissions';
import { disabledFeatures } from '@kitstak/entitlements';
import { isFreshSession } from './account';
import { db } from './db';
import { getOrgPlan } from './entitlements';
import { resolveActiveOrg } from './orgs';
import { getSession } from './session';

export const rolePath = '/settings/organization/roles';

export async function editorContext() {
  if (!usesCoreRoles('core')) return null;
  const session = await getSession();
  if (!session) return null;
  const org = await resolveActiveOrg(session);
  if (!org) return null;
  const userId = session.user.id;
  const roles = await loadAssignments(db, { orgId: org.id, userId, app: 'core' });
  const principal = {
    kind: 'session',
    orgId: org.id,
    userId,
    assignments: unscopedAssignments(roles),
  } as const;
  if (
    !principal.assignments.some(
      (a) => (a.role === 'core.owner' || a.role === 'core.admin') && a.permissions.length > 0,
    )
  )
    return null;
  const plan = await getOrgPlan(org.id);
  if (
    !['core.roles.read', 'core.roles.update'].every((id) => portalGrant(principal, org.id, plan.disabled, id))
  )
    return null;
  const apps = ROLE_APPS.filter(
    (app) =>
      usesCoreRoles(app) &&
      (app === 'core' ||
        plan.modules.some(
          (s) => s.module === app && s.entitled && (plan.devAllowAll || s.plan.access === 'full'),
        )),
  );
  return { orgId: org.id, userId, apps, freshSession: isFreshSession(session.session.createdAt) };
}

const request = z.object({
  orgId: z.uuid(),
  app: z.enum(ROLE_APPS),
  operation: z.enum(['create', 'assign', 'remove']),
});
const uuid = z.uuid();
const dimensions: Partial<Record<RoleApp, readonly string[]>> = {
  projects: ['project'],
  crew: ['site'],
  wms: ['warehouse', 'client'],
};
export function roleScopes(app: RoleApp, form: FormData): Scopes {
  return Object.fromEntries(
    (dimensions[app] ?? []).map((key) => {
      const raw = z.string().trim().min(1).max(20000).parse(form.get(key));
      const ids = raw.split(',').map((v) => v.trim());
      if (raw !== 'all' && ids.some((v) => !v || v === 'all')) throw new Error('Invalid scope');
      if (raw !== 'all' && app !== 'wms') ids.forEach((id) => uuid.parse(id));
      return [key, raw === 'all' ? 'all' : ids];
    }),
  );
}

// Identity, tenant, active modules and grants come from this request, never from the rendered page.
export async function changeRole(form: FormData) {
  const { orgId, app, operation } = request.parse(Object.fromEntries(form));
  const ctx = await editorContext();
  if (!ctx || orgId !== ctx.orgId || !ctx.apps.includes(app) || !ctx.freshSession) return false;
  const { userId } = ctx;
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'app-roles:' + app + ':' + orgId}))`);
      await tx.execute(sql`select set_config('kitstak.role_actor',${userId},true)`);
      await tx.execute(
        sql`select id from core.member_roles where org_id=${orgId} and user_id=${userId} order by id for share`,
      );
      const assignments = await loadAssignments(tx, { orgId, userId });
      const principal = {
        kind: 'session',
        orgId,
        userId,
        assignments: unscopedAssignments(assignments),
      } as const;
      const permission =
        operation === 'create'
          ? 'core.roles.create'
          : operation === 'remove'
            ? 'core.roles.delete'
            : 'core.roles.update';
      const disabled = await disabledFeatures(tx, orgId);
      if (app !== 'core' && disabled.has(app + '.app')) return false;
      if (!portalGrant(principal, orgId, disabled, permission)) return false;
      const has = (id: string) =>
        principal.assignments.some((a) => a.role === id && a.permissions.length > 0);
      const grantor: Grantor = {
        // Preserve finite grants for per-permission reach checks. Administration itself requires unscoped authority.
        principal: { ...principal, assignments },
        orgOwnerOrAdmin: has('core.owner') || has('core.admin'),
        appOwner: has(app + '.owner'),
        freshSession: ctx.freshSession,
      };
      if (!grantor.orgOwnerOrAdmin) return false;
      if (operation === 'create') {
        const permissions = z.array(z.string()).min(1).parse(form.getAll('permission'));
        const held = effectivePermissions(grantor.principal, app);
        if (!permissions.every((id) => held.has(id))) return false;
        await createCustomRole(tx, {
          orgId,
          app,
          label: z.string().trim().min(1).max(80).parse(form.get('label')),
          permissions,
          grantor,
        });
        return true;
      }
      const target = uuid.parse(form.get('userId'));
      if (target === userId) return false;
      if (operation === 'remove') {
        const id = uuid.parse(form.get('id'));
        const row =
          await tx.execute(sql`select id from core.member_roles where id=${id} and org_id=${orgId} and user_id=${target}
        and app=${app} and (template is null or (app<>'core' and template <> 'crew.linked_person' and template not like '%.owner')) for update`);
        if (!row.rows.length) return false;
        return removeRole(tx, { orgId, id, grantor });
      }
      const selected = z.string().parse(form.get('role'));
      const template = getTemplate(selected);
      // Core membership and billing templates follow their dedicated owners.
      if (
        template &&
        (app === 'core' ||
          template.relation ||
          template.addOn ||
          homeApp(template.app) !== app ||
          selected.endsWith('.owner'))
      )
        return false;
      await assignRole(tx, {
        orgId,
        userId: target,
        app,
        grantor,
        scopes: roleScopes(app, form),
        ...(template ? { template: selected } : { roleId: uuid.parse(selected) }),
      });
      return true;
    },
    { isolationLevel: 'serializable' },
  );
}

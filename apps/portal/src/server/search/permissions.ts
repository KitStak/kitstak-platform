import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import { resolveAppAssignments, usesCoreRoles } from '@kitstak/db/member-roles';
import { fieldDenies, unscopedAssignments } from '@kitstak/permissions/effective';
import { domainAccess } from '@kitstak/capabilities';
import { getTemplate, type RoleAssignment } from '@kitstak/permissions';
import { assignmentOf } from '@kitstak/permissions/effective';
import { canSearch } from '@/lib/org-permissions';
import type { Module } from '@kitstak/entitlements';
import type { SearchContext } from './context';

export function searchRoles(ids: readonly string[]): RoleAssignment[] {
  return ids.flatMap((id) => {
    const template = getTemplate(id);
    return template ? [assignmentOf(template)] : [];
  });
}

/** runSearch dispatches only entitled sources. Record visibility remains in the source SQL. */
export function searchChecker(
  ctx: Pick<SearchContext, 'orgId' | 'userId' | 'orgRoleRaw'>,
  app: Module,
  assignments: readonly RoleAssignment[],
) {
  const { orgId, userId } = ctx;
  const who = {
    kind: 'session',
    orgId,
    userId,
    assignments: assignments.filter((a) => a.app === app),
  } as const;
  const allowed = !!orgId && !!userId && canSearch(ctx.orgRoleRaw, app);
  return (id: string | undefined) => allowed && !!id && domainAccess(app, who, id, { orgId }).allow;
}

/** Read the current grant set in the source transaction. A failed lookup is never a legacy grant. */
export async function sourceAccess(
  ctx: SearchContext,
  app: Module,
  legacy: readonly RoleAssignment[],
  warehouseIds?: ReadonlySet<string>,
) {
  const loaded = await resolveAppAssignments(ctx.db, { app, orgId: ctx.orgId, userId: ctx.userId }, legacy);
  const active = usesCoreRoles(app);
  // Catalog rows do not have a warehouse column. The grant itself still needs both
  // dimensions. Empty or missing dimensions must never enable a page or a lookup.
  const required =
    app === 'wms'
      ? ['warehouse', 'client']
      : app === 'crew'
        ? ['site']
        : app === 'projects'
          ? ['project']
          : [];
  const assignments = !active
    ? loaded
    : loaded.filter((grant) =>
        required.every((key) => {
          const scope = grant.scopes?.[key];
          // A catalog grant needs at least one warehouse the profile can actually reach.
          if (app === 'wms' && key === 'warehouse')
            return (
              !!warehouseIds?.size &&
              (scope === 'all' || (Array.isArray(scope) && scope.some((id) => warehouseIds.has(id))))
            );
          return scope === 'all' || (Array.isArray(scope) && scope.length > 0);
        }),
      );
  const check = searchChecker(
    ctx,
    app,
    app === 'wms' || app === 'crew' ? assignments : unscopedAssignments(assignments),
  );
  const denies = fieldDenies({ assignments: loaded }, app);

  // Keep dimensions paired within one grant. Combining independent IN lists would allow
  // warehouse A / client Y when only A/X and B/Y had been granted.
  function where(permission: string, columns: Readonly<Record<string, SQL>>): SQL {
    if (!active) return sql`true`;
    const predicates: SQL[] = [];
    for (const assignment of assignments) {
      // A Projects template supplies the organization role. Its record grant is derived
      // separately from project membership, ownership and visibility on each matching row.
      const relationship =
        app === 'projects' &&
        permission === 'projects.projects.read' &&
        getTemplate(assignment.role)?.app === 'projects';
      if (!relationship && !searchChecker(ctx, app, [assignment])(permission)) continue;
      const scopes = assignment.scopes ?? {};
      if (
        Object.entries(scopes).some(([key, value]) => {
          // Catalog records have a client but no warehouse. A warehouse restriction must
          // never disappear from shipment and work order predicates.
          if (app === 'wms' && key === 'warehouse' && !Object.hasOwn(columns, key)) return false;
          return value !== 'all' && !Object.hasOwn(columns, key);
        })
      )
        continue;
      const checks = Object.entries(columns).map(([key, column]) => {
        const ids = scopes[key];
        if (ids === 'all') return sql`true`;
        if (!ids?.length) return sql`false`;
        return sql`${column} in (${sql.join(
          ids.map((id) => (app === 'wms' ? sql`${id}::text` : sql`${id}::uuid`)),
          sql`, `,
        )})`;
      });
      predicates.push(checks.length ? sql`(${sql.join(checks, sql` and `)})` : sql`true`);
    }
    return predicates.length ? sql`(${sql.join(predicates, sql` or `)})` : sql`false`;
  }

  return { active, assignments, check, where, denies };
}

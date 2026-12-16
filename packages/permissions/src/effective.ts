/**
 * What a principal holds, from its role assignments alone (PR-3, PR-5, PR-6, PR-7). Pure and free of the registry,
 * so an app's client code can read its own role templates (`@kitstak/permissions/apps/<app>`) without shipping the
 * whole registry. The server check is `authorize()`.
 */
import { appOf, homeApp } from './ids';
import type { App, Principal, ResourceRef, RoleAssignment, RoleTemplate, ScopeValue, Scopes } from './types';

/** A suspension anywhere in Better Auth's comma-separated roles disables the whole membership. */
export function isSuspendedMembership(raw: string): boolean {
  return /(^|,)\s*deactivated:/i.test(raw);
}

/** The assignment a person holds through a template, with its scopes (PR-6). */
export function assignmentOf(template: RoleTemplate, scopes?: Scopes): RoleAssignment {
  return {
    app: template.app,
    role: template.id,
    permissions: template.permissions,
    ...(scopes ? { scopes } : {}),
  };
}

/** PR-5: an assignment grants permissions of the app that granted it, never of a sibling app. */
export function grantsHere(assignment: RoleAssignment, permission: string): boolean {
  return (
    homeApp(assignment.app) === homeApp(appOf(permission)) && assignment.permissions.includes(permission)
  );
}

/** Every permission the principal holds in one app: the union of its assignments there (PR-3). */
export function effectivePermissions(
  principal: Pick<Principal, 'assignments'>,
  app: App,
): ReadonlySet<string> {
  const held = new Set<string>();
  for (const a of principal.assignments)
    if (homeApp(a.app) === homeApp(app))
      for (const p of a.permissions) if (homeApp(appOf(p)) === homeApp(app)) held.add(p);
  return held;
}

/** Whether the principal holds a permission anywhere in its org, ignoring record scope. For field grants. */
export function holds(principal: Pick<Principal, 'assignments'>, permission: string): boolean {
  return principal.assignments.some((a) => grantsHere(a, permission));
}

/** Field deny rules (PR-7): any assignment in the app that carries a deny hides the field. */
export function fieldDenies(principal: Pick<Principal, 'assignments'>, app: App): readonly string[] {
  const out = new Set<string>();
  for (const a of principal.assignments)
    if (homeApp(a.app) === homeApp(app)) for (const d of a.denies ?? []) out.add(d);
  return [...out].sort();
}

function covers(value: ScopeValue | undefined, place: string | null): boolean {
  if (value === 'all') return true;
  // Deny by default (PR-6): a kind the assignment does not name, or an empty list, covers nothing.
  if (!value || place === null) return false;
  return value.includes(place);
}

/** PR-6: a scope sits on the assignment that grants the permission. */
export function inScope(assignment: RoleAssignment, resource: ResourceRef | undefined): boolean {
  const scope = resource?.scope;
  if (!scope) return true;
  return Object.entries(scope).every(([kind, place]) => covers(assignment.scopes?.[kind], place));
}

/**
 * Grants usable over the whole requested set. Never flatten a role restricted to one place into
 * an org-wide permission. Denies still combine across every assignment (PR-7). For a list, every
 * place it can return must be covered by the same grant. Use authorize for individual records.
 */
export function unscopedAssignments(
  assignments: readonly RoleAssignment[],
  requested: Scopes = {},
): RoleAssignment[] {
  return assignments.map((assignment) => {
    const scopes = assignment.scopes ?? {};
    const kinds = new Set([...Object.keys(requested), ...Object.keys(scopes)]);
    for (const kind of kinds) {
      const held = scopes[kind];
      const needed = requested[kind];
      if (held === 'all') continue;
      if (
        !Array.isArray(held) ||
        !Array.isArray(needed) ||
        needed.length === 0 ||
        !needed.every((id) => typeof id === 'string' && id.length > 0 && held.includes(id))
      ) {
        return { ...assignment, permissions: [] };
      }
    }
    return assignment;
  });
}

/** Derive the role shown by legacy minimum-role labels from the same registry
 * as server grants. Non-ranked rights (e.g. program money) stay out of this view. */
export function minimumRoles<Action extends string, Role extends string>(
  names: Readonly<Record<string, string>>,
  templates: readonly RoleTemplate[],
  prefix: string,
  ascending: readonly Role[],
  actions: readonly Action[],
): Readonly<Record<Action, Role>> {
  return Object.freeze(
    Object.fromEntries(
      actions.map((action) => {
        const role = ascending.find((id) =>
          templates.some(
            (template) => template.id === prefix + id && template.permissions.includes(names[action]!),
          ),
        );
        if (!role) throw new Error('Unknown ranked permission ' + prefix + action);
        return [action, role];
      }),
    ) as Record<Action, Role>,
  );
}

/**
 * Project a set of grants onto an entire query range. Every combination of values
 * must be covered by a grant for the same permission. In particular, A/X and B/Y
 * never imply A/Y or B/X. "all" cannot be satisfied by enumerating today's rows.
 * Keep the original scopes and all field denies for subsequent record checks.
 */
export function coveringAssignments(rows: readonly RoleAssignment[], requested: Scopes): RoleAssignment[] {
  const dimensions = Object.entries(requested);
  const candidates = rows.filter(
    (row) =>
      Object.entries(row.scopes ?? {}).every(
        ([kind, value]) => value === 'all' || Object.hasOwn(requested, kind),
      ) &&
      dimensions.every(
        ([kind, values]) =>
          row.scopes?.[kind] === 'all' ||
          (values !== 'all' && values.some((id) => covers(row.scopes?.[kind], id))),
      ),
  );
  function coversRange(grants: readonly RoleAssignment[], index = 0): boolean {
    if (!grants.length) return false;
    const next = dimensions[index];
    if (!next) return true;
    const [kind, needed] = next;
    const all = grants.filter((row) => row.scopes?.[kind] === 'all');
    if (coversRange(all, index + 1)) return true;
    if (needed === 'all' || !needed.length) return false;
    return needed.every(
      (id) =>
        Boolean(id) &&
        coversRange(
          grants.filter((row) => covers(row.scopes?.[kind], id)),
          index + 1,
        ),
    );
  }
  const byPermission = new Map<string, RoleAssignment[]>();
  for (const row of candidates) {
    for (const permission of row.permissions) {
      if (homeApp(appOf(permission)) !== homeApp(row.app)) continue;
      const grants = byPermission.get(permission) ?? [];
      grants.push(row);
      byPermission.set(permission, grants);
    }
  }
  const allowed = new Set<string>();
  for (const [permission, grants] of byPermission) if (coversRange(grants)) allowed.add(permission);
  return rows.map((row) => ({
    ...row,
    permissions: candidates.includes(row)
      ? row.permissions.filter((id) => allowed.has(id) && homeApp(appOf(id)) === homeApp(row.app))
      : [],
  }));
}

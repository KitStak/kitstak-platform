/**
 * What a principal holds, from its role assignments alone (PR-3, PR-5, PR-6, PR-7). Pure and free of the registry,
 * so an app's client code can read its own role templates (`@kitstak/permissions/apps/<app>`) without shipping the
 * whole registry. The server check is `authorize()`.
 */
import { appOf, homeApp } from './ids';
import type { App, Principal, ResourceRef, RoleAssignment, RoleTemplate, ScopeValue, Scopes } from './types';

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

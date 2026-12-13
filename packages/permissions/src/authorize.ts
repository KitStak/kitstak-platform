/**
 * `authorize()`: the one server check for layers 1, 4, 5 and 6 of the brief (B 18.1), in the order of T-20
 * section 5.1. Pure and deny by default: an unknown permission, a missing entitlement, a role from another app or
 * a scope that is not written down all refuse. Each layer refuses with one status, so a test can tell which layer
 * said no. Layer 2 and 3 (capabilities) are T-09's `canAccess`, which calls this.
 *
 * The caller loads the principal's role assignments per request (revocation, AZ-23: nothing is cached across
 * requests) and keeps rules that belong to a record (own expense, closed month) in its domain, passed as `state`.
 */
import { appOf, getPermission, isRead } from './registry';
import type {
  App,
  AuthorizeContext,
  Decision,
  Principal,
  ResourceRef,
  RoleAssignment,
  ScopeValue,
} from './types';

/** Kiosks and floor tablets act only through this fixed list (PR-10). */
export const KIOSK_PERMISSIONS: readonly string[] = ['crew.self.clock', 'pulse.production.log'];

/** No token manages roles, grants or changes a scope (PR-8, PR-10), whatever its scopes say. */
const NEVER_BY_TOKEN = /\.(roles|project_members)\.|^core\.(members|invitations|billing|api_tokens)\./;

/** Core permissions belong to the organization: only an organization (core) assignment grants them. */
const homeApp = (app: App): App => (app === 'portal' ? 'core' : app);

/** PR-5: an assignment grants permissions of the app that granted it, never of a sibling app. */
export function grantsHere(assignment: RoleAssignment, permission: string): boolean {
  return (
    homeApp(assignment.app) === homeApp(appOf(permission)) && assignment.permissions.includes(permission)
  );
}

/** Every permission the principal holds in one app: the union of its assignments there (PR-3). */
export function effectivePermissions(principal: Principal, app: App): ReadonlySet<string> {
  const held = new Set<string>();
  for (const a of principal.assignments)
    if (homeApp(a.app) === homeApp(app))
      for (const p of a.permissions) if (homeApp(appOf(p)) === homeApp(app)) held.add(p);
  return held;
}

/** Whether the principal holds a permission anywhere in its org, ignoring record scope. For field grants. */
export function holds(principal: Principal, permission: string): boolean {
  return principal.assignments.some((a) => grantsHere(a, permission));
}

/** Field deny rules (PR-7): any assignment in the app that carries a deny hides the field. */
export function fieldDenies(principal: Principal, app: App): readonly string[] {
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

const deny = (
  permission: string,
  layer: Extract<Decision, { allow: false }>['layer'],
  status: 402 | 403 | 404 | 409,
  code: string,
  reason?: string,
): Decision => ({ allow: false, permission, layer, status, code, ...(reason ? { reason } : {}) });

/**
 * May this principal do this action on this record? `ctx.entitlements` is either each app's layer 1 state or
 * `'gated'`, which says a gate earlier in the same request already enforced layer 1 for this app (each app's
 * plan gate today). Leaving the app's state out refuses.
 */
export function authorize(
  principal: Principal,
  permission: string,
  resource: ResourceRef | undefined,
  ctx: AuthorizeContext,
): Decision {
  const def = getPermission(permission);
  if (!def) return deny(permission, 'unknown', 403, 'permission.unknown');

  // Step 2: the record belongs to the principal's org, or it does not exist for them.
  if (resource && resource.orgId !== principal.orgId) return deny(permission, 'tenant', 404, 'not_found');

  // Step 3: entitlement (layer 1).
  const write = ctx.write ?? !isRead(permission);
  if (ctx.entitlements !== 'gated') {
    const app = homeApp(appOf(permission));
    const state = app === 'core' ? 'full' : ctx.entitlements[app];
    if (!state || state === 'locked') return deny(permission, 'entitlement', 402, 'plan.locked');
    if (state === 'view_only' && write) return deny(permission, 'entitlement', 402, 'plan.read_only');
  }

  // Step 5: the permission (layer 4), union of the principal's own app roles.
  const granting = principal.assignments.filter((a) => grantsHere(a, permission));
  if (granting.length === 0) return deny(permission, 'permission', 403, 'forbidden');
  if (
    principal.kind === 'token' &&
    (NEVER_BY_TOKEN.test(permission) || !principal.tokenAllows.includes(permission))
  )
    return deny(permission, 'token', 403, 'token_scope');
  if (principal.kind === 'kiosk') {
    if (!KIOSK_PERMISSIONS.includes(permission)) return deny(permission, 'kiosk', 403, 'kiosk');
    const site = resource?.scope?.site;
    if (site !== undefined && site !== principal.siteId) return deny(permission, 'kiosk', 403, 'kiosk');
  }

  // Step 6: scope (layer 5). Out of scope reads as missing, so existence does not leak.
  if (!granting.some((a) => inScope(a, resource))) return deny(permission, 'scope', 404, 'not_found');

  // Step 7: state and separation of duties (layer 6).
  const reason = ctx.state?.() ?? null;
  if (reason) return deny(permission, 'state', 409, 'state', reason);

  // Step 8 is applied by the caller on the response with `fieldDenies` and `holds`.
  return { allow: true, permission, denies: fieldDenies(principal, appOf(permission)) };
}

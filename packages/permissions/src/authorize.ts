import { tokenPermissions } from './token-policy';
/**
 * `authorize()`: the one server check for layers 1, 4, 5 and 6 of the brief (B 18.1), in the order of T-20
 * section 5.1. Pure and deny by default: an unknown permission, a missing entitlement, a role from another app or
 * a scope that is not written down all refuse. Each layer refuses with one status, so a test can tell which layer
 * said no. Layer 2 and 3 (capabilities) are T-09's `canAccess`, which calls this.
 *
 * The caller loads the principal's role assignments per request (revocation, AZ-23: nothing is cached across
 * requests) and keeps rules that belong to a record (own expense, closed month) in its domain, passed as `state`.
 */
import { fieldDenies, grantsHere, inScope } from './effective';
import { appOf, homeApp } from './ids';
import { getPermission, isRead } from './registry';
import type { AuthorizeContext, Decision, Principal, ResourceRef } from './types';

/** Kiosks and floor tablets act only through this fixed list (PR-10). */
export const KIOSK_PERMISSIONS: readonly string[] = ['crew.self.clock', 'pulse.production.log'];

/** No token manages roles, grants or changes a scope (PR-8, PR-10), whatever its scopes say. */
const NEVER_BY_TOKEN =
  /\.(roles|project_members)\.|^core\.(members\.(?!read$)|invitations\.|billing\.|api_tokens\.)/;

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
    (NEVER_BY_TOKEN.test(permission) ||
      def.token === 'never' ||
      !principal.tokenRequest ||
      !principal.tokenAllows.includes(permission) ||
      !tokenPermissions(principal.tokenRequest).includes(permission) ||
      (def.token === 'actions' &&
        !def.tokenActions.includes(principal.tokenRequest.app + '.' + principal.tokenRequest.action)))
  )
    return deny(permission, 'token', 403, 'token_scope');
  if (principal.kind === 'kiosk') {
    if (!KIOSK_PERMISSIONS.includes(permission)) return deny(permission, 'kiosk', 403, 'kiosk');
    // Deny by default: a kiosk acts only on a record that names its own site.
    if (resource?.scope?.site !== principal.siteId) return deny(permission, 'kiosk', 403, 'kiosk');
  }

  // Step 6: scope (layer 5). Out of scope reads as missing, so existence does not leak.
  if (!granting.some((a) => inScope(a, resource))) return deny(permission, 'scope', 404, 'not_found');

  // Step 7: state and separation of duties (layer 6).
  const reason = ctx.state?.() ?? null;
  if (reason) return deny(permission, 'state', 409, 'state', reason);

  // Step 8 is applied by the caller on the response with `fieldDenies` and `holds`.
  return { allow: true, permission, denies: fieldDenies(principal, appOf(permission)) };
}

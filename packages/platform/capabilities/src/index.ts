import type { Module } from '@kitstak/entitlements';
import {
  authorize,
  getPermission,
  isRead,
  type Principal,
  type ResourceRef,
  type Entitlement,
  type Decision,
} from '@kitstak/permissions';
import { CAPABILITIES, type CapabilityId, type Capability } from './registry';
export * from './registry';

export interface Tenant {
  readonly orgId: string;
  readonly entitlements: Readonly<Partial<Record<Module, Entitlement>>>;
  readonly settings: Readonly<Partial<Record<CapabilityId, boolean>>>;
}
/** Server-loaded membership and app seats for this request, never a browser payload. */
export interface Actor {
  readonly principal: Principal;
  readonly apps: readonly Module[];
}
type Access =
  Decision | { allow: false; permission: string; status: 403; layer: 'configuration' | 'app'; code: string };

function definition(id: string): Capability | undefined {
  return Object.hasOwn(CAPABILITIES, id) ? CAPABILITIES[id as CapabilityId] : undefined;
}
function groups(def: Capability): readonly (readonly Module[])[] {
  return def.requires.map((r) => (typeof r === 'string' ? [r] : r));
}
function entitled(tenant: Tenant, def: Capability, m: Module) {
  const access = tenant.entitlements[m];
  return access === 'full' || (access === 'view_only' && def.writes !== m && !def.closesFallback);
}
function enabledProvider(tenant: Tenant, def: Capability, m: Module) {
  return tenant.settings[`${m}.app`] !== false && entitled(tenant, def, m);
}
function configured(tenant: Tenant, id: CapabilityId, def: Capability) {
  const setting = tenant.settings[id];
  return !def.planned && (def.optIn ? setting === true : setting !== false);
}
/** Exposure only. A visible navigation item never authorizes a record read or mutation. */
export function availability(tenant: Tenant, apps: readonly Module[], id: CapabilityId) {
  const def = definition(id);
  if (!def || !configured(tenant, id, def)) return 'off';
  let readOnly = false;
  for (const group of groups(def)) {
    const active = group.filter((m) => apps.includes(m) && enabledProvider(tenant, def, m));
    if (!active.length) return 'off';
    if (!active.some((m) => tenant.entitlements[m] === 'full')) readOnly = true;
  }
  return readOnly ? 'read_only' : 'full';
}
/** Providers actually available to the user, including the any-of case in Portal Ask. */
export function providers(tenant: Tenant, apps: readonly Module[], id: CapabilityId): Module[] {
  const def = definition(id);
  if (!def || availability(tenant, apps, id) === 'off') return [];
  return groups(def)
    .flat()
    .filter((m) => apps.includes(m) && enabledProvider(tenant, def, m));
}
export interface Action {
  readonly capability?: CapabilityId;
  readonly permission: string;
  readonly state?: () => string | null;
}
// Only domainAccess can continue a request whose plan and app switch have already
// been checked. A string property on a caller-supplied tenant must never skip them.
const checkedApp = Symbol('checked app');

/** T-08 owns permission bindings. Unmapped actions fail closed until an explicit binding exists. */
export function canAccess(
  tenant: Tenant | { orgId: string; [checkedApp]: Module },
  user: Actor,
  action: Action,
  resource?: ResourceRef,
): Access {
  const { permission, state } = action;
  const principal = user.principal;
  if (!tenant.orgId || tenant.orgId !== principal.orgId || (resource && resource.orgId !== tenant.orgId))
    return { allow: false, permission, status: 404, layer: 'tenant', code: 'not_found' };
  const binding = getPermission(permission)?.capability;
  const id = action.capability ?? binding;
  const def = id && definition(id);
  if (!def || (def.permission ? permission !== def.permission : id !== binding))
    return { allow: false, permission, status: 403, layer: 'unknown', code: 'permission.unknown' };
  // The synchronous domain adapters run after the request's plan and configuration gate.
  // A host gate cannot substitute for a different application's permission.
  if (checkedApp in tenant) {
    const app = tenant[checkedApp];
    const owner = permission.split('.')[0];
    if (
      action.capability ||
      (owner !== app && owner !== 'core') ||
      !user.apps.includes(app) ||
      (owner !== 'core' && binding !== app + '.app')
    )
      return { allow: false, permission, status: 403, layer: 'app', code: 'app.denied' };
    return authorize(principal, permission, resource, { entitlements: 'gated', ...(state ? { state } : {}) });
  }
  const required = groups(def);
  if (required.some((g) => !g.some((m) => entitled(tenant, def, m))))
    return { allow: false, permission, status: 402, layer: 'entitlement', code: 'plan.locked' };
  const own = permission.split('.')[0] as Module;
  if (tenant.entitlements[own] === 'view_only' && !isRead(permission))
    return { allow: false, permission, status: 402, layer: 'entitlement', code: 'plan.read_only' };
  if (
    !configured(tenant, id as CapabilityId, def) ||
    required.some((g) => !g.some((m) => enabledProvider(tenant, def, m)))
  )
    return { allow: false, permission, status: 403, layer: 'configuration', code: 'capability.disabled' };
  if (required.some((g) => !g.some((m) => user.apps.includes(m) && enabledProvider(tenant, def, m))))
    return { allow: false, permission, status: 403, layer: 'app', code: 'app.denied' };
  return authorize(principal, permission, resource, {
    entitlements: tenant.entitlements,
    ...(state ? { state } : {}),
  });
}
/** A capability alone is an exposure question only. Record and state checks require an action. */
export function can(
  ctx: { tenant: Tenant; user: Actor; resource?: ResourceRef },
  action: Action | { capability: CapabilityId },
) {
  if ('permission' in action) return canAccess(ctx.tenant, ctx.user, action, ctx.resource).allow;
  if (ctx.resource || !ctx.tenant.orgId || ctx.tenant.orgId !== ctx.user.principal.orgId) return false;
  const permission = definition(action.capability)?.permission;
  if (permission) return canAccess(ctx.tenant, ctx.user, { ...action, permission }).allow;
  return availability(ctx.tenant, ctx.user.apps, action.capability) !== 'off';
}

/** Preserve per-request plan enforcement and the server-loaded role scopes at synchronous domain boundaries. */
export function domainAccess(app: Module, principal: Principal, permission: string, resource: ResourceRef) {
  const apps = principal.assignments.some(
    (a) => a.app === app || (a.app === 'core' && permission.startsWith('core.')),
  )
    ? [app]
    : [];
  return canAccess(
    { orgId: principal.orgId, [checkedApp]: app },
    { principal, apps },
    { permission },
    resource,
  );
}

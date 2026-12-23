/**
 * The inputs of `resolvePanel` built from what a host read on the server for this request. Pure: the host does
 * the reads (plan, switches, role assignments), these functions only put them in the shape the resolver takes,
 * so every host builds them the same way.
 */
import { MODULES, type Module, type ModuleAccess } from '@kitstak/entitlements';
import type { Entitlement, RoleAssignment } from '@kitstak/permissions';
import { CAPABILITIES, type Actor, type CapabilityId, type Tenant } from '../index';

const ENTITLEMENT: Readonly<Record<ModuleAccess, Entitlement>> = {
  full: 'full',
  read_only: 'view_only',
  locked: 'locked',
};

/**
 * The organization as the resolver reads it. `access` is each app's plan level; an app left out is locked.
 * `switches` are the organization's `core.capability_settings` rows; an id that is not a capability is dropped.
 */
export function panelTenant(
  orgId: string,
  access: Readonly<Partial<Record<Module, ModuleAccess>>>,
  switches: Iterable<readonly [capability: string, enabled: boolean]> = [],
): Tenant {
  const entitlements: Partial<Record<Module, Entitlement>> = {};
  for (const app of MODULES) entitlements[app] = ENTITLEMENT[access[app] ?? 'locked'];
  const settings: Partial<Record<CapabilityId, boolean>> = {};
  for (const [id, enabled] of switches) {
    if (Object.hasOwn(CAPABILITIES, id) && typeof enabled === 'boolean')
      settings[id as CapabilityId] = enabled;
  }
  return { orgId, entitlements, settings };
}

/**
 * The signed in person. They have a seat in each app where they hold a role that grants something; a role
 * with no permission (a suspended or unplaced one) is not a seat.
 */
export function panelActor(
  who: { readonly orgId: string; readonly userId: string },
  assignments: readonly RoleAssignment[],
): Actor {
  const apps = MODULES.filter((app) => assignments.some((a) => a.app === app && a.permissions.length > 0));
  return { apps, principal: { kind: 'session', orgId: who.orgId, userId: who.userId, assignments } };
}

/**
 * For a record that belongs to no place of these kinds (a WMS client has no warehouse): a role limited to
 * some places of the kind counts, and a role limited to none grants nothing. Its field denies stay (PR-7).
 */
export function anyPlace(
  assignments: readonly RoleAssignment[],
  app: RoleAssignment['app'],
  kinds: readonly string[],
): RoleAssignment[] {
  return assignments.map((assignment) => {
    if (assignment.app !== app || !assignment.scopes) return assignment;
    const scopes = { ...assignment.scopes };
    for (const kind of kinds) {
      const value = scopes[kind];
      if (value === undefined || value === 'all') continue;
      if (value.length === 0) return { ...assignment, permissions: [] };
      scopes[kind] = 'all';
    }
    return { ...assignment, scopes };
  });
}

/**
 * Better Auth organization-plugin access control.
 *
 * Governs Better Auth's own organization endpoints (invite, update member, teams...).
 * Application permissions live in each app (e.g. CRM `src/server/rbac`); role names are shared.
 *
 * Extracted from `apps/crm/src/server/auth/access-control.ts` (blueprint §1.1).
 */
import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements, memberAc, ownerAc } from 'better-auth/plugins/organization/access';

export const orgAccessControl = createAccessControl(defaultStatements);

/** The role name of a person who only manages billing. */
export const BILLING_ONLY_ROLE = 'billing';

/** The role name of a person who only works in the warehouse ("Warehouse only" on screen). */
export const WAREHOUSE_ONLY_ROLE = 'warehouse';

/** The apps a warehouse only person may open, besides the Portal. */
export const WAREHOUSE_ONLY_APPS = ['wms', 'crew'] as const;

/**
 * True when the `core.member.role` string limits the person to the warehouse apps: it holds
 * `warehouse`, and the only other role it may hold is `billing` (`warehouse,billing` is a floor
 * lead who also pays the bills). Role strings are comma lists; a `deactivated:` prefix means no
 * access at all, so it answers false. Any other role (`member`, `viewer`, `admin`, `owner`,
 * `guest`) gives the person that role's apps, and this answers false. PURE.
 */
export function isWarehouseOnlyRole(role: string | null | undefined): boolean {
  if (typeof role !== 'string' || role.trim().toLowerCase().startsWith('deactivated:')) return false;
  const parts = role
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  return (
    parts.includes(WAREHOUSE_ONLY_ROLE) &&
    parts.every((part) => part === WAREHOUSE_ONLY_ROLE || part === BILLING_ONLY_ROLE)
  );
}

export const orgRoles = {
  owner: orgAccessControl.newRole(ownerAc.statements),
  admin: orgAccessControl.newRole(adminAc.statements),
  member: orgAccessControl.newRole(memberAc.statements),
  viewer: orgAccessControl.newRole(memberAc.statements),
  guest: orgAccessControl.newRole({ organization: [], member: [], invitation: [], team: [], ac: [] }),
  /**
   * Billing only (billing review round 2): the bookkeeper or the person who pays the bills. This
   * role may see and manage Billing in the Portal and nothing else. It gives no rights over the
   * organization and no access to CRM, WMS, Projects or Pulse: every app reads role names from its
   * own list, and this name is on none of them. It uses no seat (`CATALOG.freeRoles` in
   * @kitstak/billing).
   */
  [BILLING_ONLY_ROLE]: orgAccessControl.newRole({
    organization: [],
    member: [],
    invitation: [],
    team: [],
    ac: [],
  }),
  /**
   * Warehouse only: floor staff who sign in to the WMS and Crew and nothing else. Like `billing`, it
   * gives no rights over the organization (no invites, no role changes). The WMS and Crew list this
   * name; CRM, Projects, Pulse and Ledger read role names from their own lists, and it is on none of
   * them, so they refuse the person. It uses no seat (`CATALOG.freeRoles` in @kitstak/billing). The
   * WMS gives it to the people a warehouse admin adds there.
   */
  [WAREHOUSE_ONLY_ROLE]: orgAccessControl.newRole({
    organization: [],
    member: [],
    invitation: [],
    team: [],
    ac: [],
  }),
};

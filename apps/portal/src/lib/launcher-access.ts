/**
 * Which launcher tiles a person may see, by each app's own gate (CFG-01, AZ-20; T-19 M-4). A tile
 * shows only for an app the plan opens and the person may open, so a tile never leads to an
 * app's "Ask an admin for access" screen. The roles come from the same bridge resolvers the
 * apps and Portal search use (`resolvePulseAccess`, `resolveCrewAccess`, `resolveLedgerAccess`, and
 * the WMS's own access rule, `@kitstak/db/wms-access`), read in
 * apps/portal/src/server/app-access.ts.
 *
 * Per app:
 *   - Pulse and Ledger: open with any role but `none` (their layouts show the no-access screen
 *     for `none`).
 *   - Crew: opens with any role but `none`. Its org wide numbers show only to a person Crew lets
 *     see every site (`seesEverySite`), and weeks to approve only with `hours:approve`. A person with role `none` who is linked to a Crew
 *     person still opens My work and the phone clock (apps/crew/src/app/(app)/layout.tsx), so
 *     their tile goes to My work and carries no org wide numbers.
 *   - WMS: opens with an active profile in the org's warehouse. With no warehouse yet, only for an
 *     org owner or admin, who may set one up, and not while the plan is view only.
 *   - CRM and Projects have no app role: every member opens them. The Projects card counts only
 *     the projects the person may see (apps/portal/src/server/onboarding.ts).
 * A role that could not be read counts as `none` (fail closed): the tile and its numbers hide.
 */
import type { RoleAssignment } from '@kitstak/permissions';
import { parseOrgRole as parseProjectsOrgRole } from '@kitstak/pm-bridge/permissions';
import type { Module } from '@kitstak/entitlements';
import { canApproveHours, seesEverySite, type CrewRole } from '@kitstak/crew-bridge';
import type { LedgerRole } from '@kitstak/ledger-bridge';
import type { PulseRole } from '@kitstak/pulse-bridge';

/** The person's role in each app with app roles. null: the app is not on the plan, so not read. */
export interface LauncherAppRoles {
  readonly pulse: PulseRole | null;
  readonly crew: {
    readonly role: CrewRole;
    /** Sites the role covers; null for every site. */
    readonly siteIds: readonly string[] | null;
    readonly linkedPersonId: string | null;
  } | null;
  readonly ledger: LedgerRole | null;
  /** Whether the WMS opens for the person. */
  readonly wms: boolean | null;
}

export const NO_APP_ROLES: LauncherAppRoles = { pulse: null, crew: null, ledger: null, wms: null };

export type LauncherTileAccess =
  | { readonly opens: false }
  /** `path`: where the tile goes in the app. `live`: the tile may carry the app's live numbers. */
  | { readonly opens: true; readonly path: '/' | '/me'; readonly live: boolean };

const HIDDEN: LauncherTileAccess = { opens: false };
const FULL: LauncherTileAccess = { opens: true, path: '/', live: true };

export function launcherTileAccess(module: Module, roles: LauncherAppRoles): LauncherTileAccess {
  switch (module) {
    case 'pulse':
      return roles.pulse && roles.pulse !== 'none' ? FULL : HIDDEN;
    case 'ledger':
      return roles.ledger && roles.ledger !== 'none' ? FULL : HIDDEN;
    case 'crew':
      if (!roles.crew) return HIDDEN;
      if (roles.crew.role !== 'none') return { opens: true, path: '/', live: seesEverySite(roles.crew) };
      return roles.crew.linkedPersonId ? { opens: true, path: '/me', live: false } : HIDDEN;
    case 'wms':
      return roles.wms ? FULL : HIDDEN;
    case 'crm':
    case 'projects':
      return FULL;
  }
}

/** Whether the Crew tile may say how many weeks wait for approval: only to a person who approves them. */
export function crewShowsWeeksToApprove(roles: LauncherAppRoles): boolean {
  return roles.crew !== null && canApproveHours(roles.crew.role);
}

/** A missing map entry uses the legacy reader. An empty entry means Core returned no usable grant. */
export function launcherTiles(
  offered: (module: Module) => boolean,
  roles: LauncherAppRoles,
  grants: ReadonlyMap<Module, readonly RoleAssignment[]>,
  roleString: string,
) {
  return (module: Module): LauncherTileAccess => {
    const hidden = { opens: false } as const;
    if (!offered(module)) return hidden;
    const tile = launcherTileAccess(module, roles);
    const rows = grants.get(module);
    if (!rows) return tile;
    if (module === 'crew' && tile.opens && tile.path === '/me' && !rows.length) return tile;
    if (!rows.length) return hidden;
    if (module === 'wms') return tile;
    if (
      module === 'projects' &&
      !rows.some(
        (row) => row.scopes?.project === 'all' && row.role === 'projects.' + parseProjectsOrgRole(roleString),
      )
    )
      return { opens: true, path: '/', live: false } as const;
    return tile.opens ? tile : ({ opens: true, path: '/', live: false } as const);
  };
}

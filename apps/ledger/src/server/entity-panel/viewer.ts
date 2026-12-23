/**
 * Who opens an entity panel in Ledger, as the panel resolver reads them (UX-09, T-25): the organization's plan
 * and switches, and the person's Core role. Everything is read on the server for this request; nothing comes
 * from the browser. The person's Ledger roles come from the request (`ledgerAccessFor`), and their roles in a
 * sibling app from that app's bridge (`./sibling-reads`). Ledger roles carry no place, so no place is named.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { panelActor, panelTenant } from '@kitstak/capabilities/entity-panel';
import type { Actor, Tenant } from '@kitstak/capabilities';
import { coreAccess } from '@kitstak/db/member-roles';
import { MODULES, type Module, type ModuleAccess } from '@kitstak/entitlements';
import type { RoleAssignment } from '@kitstak/db/member-roles';
import { isSuspendedMembership } from '@kitstak/ledger-bridge/rights';
import { db } from '@/server/db';
import { asSystem, scoped } from '@/server/db/scope';
import type { DomainContext } from '@/server/domain/_shared';
import { orgLedgerAccess, orgSiblingLevel } from '@/server/entitlements';

type Who = Pick<DomainContext, 'orgId' | 'userId'>;

/** A sibling's plan level. A level that cannot be read is locked, so its section does not show. */
async function siblingAccess(orgId: string, app: Module): Promise<ModuleAccess> {
  const level = await orgSiblingLevel(orgId, app, 'read');
  return level === 'off' ? 'locked' : level;
}

/** The organization's plan level in every app and its capability switches. */
export const panelOrg = scoped(async function panelOrg(orgId: string): Promise<Tenant> {
  const levels = await Promise.all(
    MODULES.map(async (app): Promise<[Module, ModuleAccess]> => [
      app,
      app === 'ledger' ? await orgLedgerAccess({ id: orgId }) : await siblingAccess(orgId, app),
    ]),
  );
  const switches = await db.execute<{ capability: string; enabled: boolean }>(
    sql`select capability, enabled from core.capability_settings where org_id = ${orgId}::uuid`,
  );
  return panelTenant(
    orgId,
    Object.fromEntries(levels),
    switches.rows.map((row) => [row.capability, row.enabled === true] as const),
  );
});

/**
 * The person's organization roles, through the shared `coreAccess`: their Core role rows once the organization
 * is on Core roles, else the template of their membership. A suspended or missing membership grants nothing.
 */
export const coreAssignments = scoped(async function coreAssignments(
  who: Who,
): Promise<readonly RoleAssignment[]> {
  const member = await db.execute<{ role: string }>(
    sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
  );
  const raw = member.rows[0]?.role;
  if (!raw || isSuspendedMembership(raw)) return [];
  const roles = raw.split(',').map((role) => role.trim());
  const access = await asSystem(
    'the organization roles of the signed in person for the entity panel (the Ledger role reads only its own app rows)',
    () => coreAccess(db, who.orgId, who.userId, roles),
  );
  return access.assignments;
});

/** The apps whose roles this server reads through a bridge for a record. */
const BRIDGE_APPS: ReadonlySet<string> = new Set(['pulse', 'projects']);

/**
 * The signed in person for the resolver. `ledger` are the Ledger roles of the request, `core` the Core role
 * read here, and `bridged` the roles a sibling's bridge answered. A role never arrives under another app's name.
 */
export function panelUser(
  who: Who,
  roles: {
    readonly ledger: readonly RoleAssignment[];
    readonly core: readonly RoleAssignment[];
    readonly bridged?: readonly RoleAssignment[];
  },
): Actor {
  return panelActor({ orgId: who.orgId, userId: who.userId }, [
    ...roles.core.filter((a) => a.app === 'core'),
    ...roles.ledger.filter((a) => a.app === 'ledger'),
    ...(roles.bridged ?? []).filter((a) => BRIDGE_APPS.has(a.app)),
  ]);
}

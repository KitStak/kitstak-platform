/**
 * Who opens an entity panel in Pulse, as the panel resolver reads them (UX-09, T-25): the organization's plan
 * and switches, the person's Pulse role and their Core role. Everything is read on the server for this
 * request; nothing comes from the browser. Their roles in a sibling app come from that app's bridge
 * (`./sibling-reads`). Pulse roles carry no place, so no place is named.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Actor, Tenant } from '@kitstak/capabilities';
import { panelActor, panelTenant } from '@kitstak/capabilities/entity-panel';
import { coreAccess, type RoleAssignment } from '@kitstak/db/member-roles';
import { MODULES, type Module, type ModuleAccess } from '@kitstak/entitlements';
import { isSuspendedMembership, pulseAssignments } from '@kitstak/pulse-bridge/permissions';
import { scoped } from '@/server/db/scope';
import { rows, type DomainContext } from '@/server/domain/_shared';
import { pulseAccessFor } from '@/server/domain/access';
import { orgPulseAccess, orgSiblingLevel } from '@/server/entitlements';
import { siblingDb } from '@/server/integrations/detect';
import { logSoftFail } from '@/server/integrations/log';

/** A sibling's plan level. A level that cannot be read is locked, so its section does not show. */
async function siblingAccess(orgId: string, app: Module): Promise<ModuleAccess> {
  try {
    const level = await orgSiblingLevel(orgId, app, 'read');
    return level === 'off' ? 'locked' : level;
  } catch (error) {
    logSoftFail(orgId, 'entity-panel.siblingAccess', error);
    return 'locked';
  }
}

/** The organization's plan level in every app and its capability switches. */
export const panelOrg = scoped(async function panelOrg(orgId: string): Promise<Tenant> {
  const levels = await Promise.all(
    MODULES.map(async (app): Promise<[Module, ModuleAccess]> => [
      app,
      app === 'pulse' ? await orgPulseAccess(orgId) : await siblingAccess(orgId, app),
    ]),
  );
  const switches = await rows<{ capability: string; enabled: boolean }>(
    siblingDb,
    sql`select capability, enabled from core.capability_settings where org_id = ${orgId}::uuid`,
  );
  return panelTenant(
    orgId,
    Object.fromEntries(levels),
    switches.map((row) => [row.capability, row.enabled === true] as const),
  );
});

/**
 * The person's organization roles, through the shared `coreAccess`: their Core role rows once the organization
 * is on Core roles, else the template of their membership. A suspended or missing membership grants nothing.
 */
export const coreAssignments = scoped(async function coreAssignments(
  ctx: DomainContext,
): Promise<readonly RoleAssignment[]> {
  const [member] = await rows<{ role: string }>(
    siblingDb,
    sql`select role from core.member where organization_id = ${ctx.orgId}::uuid and user_id = ${ctx.userId}::uuid limit 1`,
  );
  if (!member?.role || isSuspendedMembership(member.role)) return [];
  const roles = member.role.split(',').map((role) => role.trim());
  return (await coreAccess(siblingDb, ctx.orgId, ctx.userId, roles)).assignments;
});

/** The person's Pulse roles, as Pulse itself decides them for this request. */
export const pulseRoles = scoped(async function pulseRoles(
  ctx: DomainContext,
): Promise<readonly RoleAssignment[]> {
  const access = await pulseAccessFor(ctx);
  return access.assignments ?? pulseAssignments(access.role, access.seesMoneySwitch);
});

/** The apps whose roles this server reads through a bridge for a record. */
const BRIDGE_APPS: ReadonlySet<string> = new Set(['ledger', 'projects']);

/** The signed in person for the resolver. A role never arrives under another app's name. */
export function panelUser(
  who: Pick<DomainContext, 'orgId' | 'userId'>,
  roles: {
    readonly pulse: readonly RoleAssignment[];
    readonly core: readonly RoleAssignment[];
    readonly bridged: readonly RoleAssignment[];
  },
): Actor {
  return panelActor({ orgId: who.orgId, userId: who.userId }, [
    ...roles.core.filter((a) => a.app === 'core'),
    ...roles.pulse.filter((a) => a.app === 'pulse'),
    ...roles.bridged.filter((a) => BRIDGE_APPS.has(a.app)),
  ]);
}

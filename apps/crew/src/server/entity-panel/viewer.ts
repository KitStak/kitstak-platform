/**
 * Who opens an entity panel in Crew, as the panel resolver reads them (UX-09, T-25): the organization's plan
 * and switches, the person's Core role and their Crew roles. Everything is read on the server for this
 * request; nothing comes from the browser. `core` tables have no Crew policy, so those two reads run through
 * the sibling handle and keep their own organization filter.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Actor, Tenant } from '@kitstak/capabilities';
import {
  anyPlace,
  panelTenant,
  type EntityType,
  type LoadedSection,
} from '@kitstak/capabilities/entity-panel';
import { crewAtSite, parseOrgRole, type CrewAccess } from '@kitstak/crew-bridge';
import { crewAssignments } from '@kitstak/crew-bridge/permissions';
import { coreAccess } from '@kitstak/db/member-roles';
import type { DomainContext } from '@/server/domain/_shared';
import { orgPanelAccess } from '@/server/entitlements';
import { siblingDb, siblingRows } from '@/server/integrations/sibling';

export type RoleAssignment = Actor['principal']['assignments'][number];
type Who = Pick<DomainContext, 'orgId' | 'userId'>;

/** What a panel route answers: the record as Crew names it, and the sections this person gets. */
export interface EntityPanelData {
  readonly subject: {
    readonly kind: EntityType;
    readonly name: string;
    readonly code?: string;
    readonly status?: string;
  };
  readonly sections: readonly LoadedSection[];
}

/** The organization's plan level in every app and its capability switches. */
export async function panelOrg(orgId: string): Promise<Tenant> {
  const [access, switches] = await Promise.all([
    orgPanelAccess(orgId),
    siblingRows<{ capability: string; enabled: boolean }>(
      sql`select capability, enabled from core.capability_settings where org_id = ${orgId}::uuid`,
    ),
  ]);
  return panelTenant(
    orgId,
    access,
    switches.map((row) => [row.capability, row.enabled === true] as const),
  );
}

/**
 * The person's organization roles, through the shared `coreAccess`: their Core role rows once the organization
 * is on Core roles, else the template of their membership. A suspended or missing membership grants nothing.
 */
export async function coreAssignments(who: Who): Promise<readonly RoleAssignment[]> {
  const member = await siblingRows<{ role: string }>(
    sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
  );
  const raw = member[0]?.role;
  // `parseOrgRole` answers null for a suspended membership, the rule Crew signs people in with.
  if (!raw || parseOrgRole(raw) === null) return [];
  const roles = raw.split(',').map((role) => role.trim());
  return (await coreAccess(siblingDb, who.orgId, who.userId, roles)).assignments;
}

const own = (access: CrewAccess): RoleAssignment[] =>
  (access.assignments ?? crewAssignments(access)).filter((assignment) => assignment.app === 'crew');

/**
 * The person's Crew roles at one site, narrowed the way the people read narrows them there (`crewAtSite`):
 * a role that does not cover the site is gone, and a pay or private deny has already taken its permission.
 */
export function crewRolesAt(access: CrewAccess, siteId: string): RoleAssignment[] {
  return own(crewAtSite(access, siteId));
}

/** The person's Crew roles for a record that sits at no site (an agency is the whole company's). */
export function crewRolesAnywhere(access: CrewAccess): RoleAssignment[] {
  return anyPlace(own(access), 'crew', ['site']);
}

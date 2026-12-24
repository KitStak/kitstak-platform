/**
 * Who opens an entity panel in the WMS, as the panel resolver reads them (UX-09, T-25): the organization's plan
 * and switches, and the person's warehouse and Core roles. Everything is read on the server for this request;
 * nothing comes from the browser.
 */
import { sql } from 'drizzle-orm';
import { anyPlace, panelActor, panelTenant } from '@kitstak/capabilities/entity-panel';
import type { Actor, Tenant } from '@kitstak/capabilities';
import { coreAccess } from '@kitstak/db/member-roles';
import { getModuleAccess, MODULES, type EntitlementsDb, type ModuleAccess } from '@kitstak/entitlements';
import { offlineEntitlements } from '@kitstak/entitlements/dev';
import type { RoleAssignment } from '@kitstak/permissions';
import { isSuspendedMembership } from '@kitstak/permissions/effective';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';
import { rowsOf } from '@/server/db/sql';

/** The organization's plan level in every app and its capability switches. */
export async function panelOrg(db: AppDb, orgId: string): Promise<Tenant> {
  const levels = await Promise.all(
    MODULES.map(async (app): Promise<[string, ModuleAccess]> => [
      app,
      offlineEntitlements() ? 'full' : await getModuleAccess(db as unknown as EntitlementsDb, orgId, app),
    ]),
  );
  const switches = rowsOf<{ capability: string; enabled: boolean }>(
    await db.execute(
      sql`select capability, enabled from core.capability_settings where org_id = ${orgId}::uuid`,
    ),
  );
  return panelTenant(
    orgId,
    Object.fromEntries(levels),
    switches.map((row) => [row.capability, row.enabled === true] as const),
  );
}

/**
 * The person's organization roles, through the shared `coreAccess`: their Core role rows once the organization
 * is on Core roles, else the template of their membership. A suspended or missing membership grants nothing.
 */
export async function coreAssignments(
  db: AppDb,
  who: { readonly orgId: string; readonly userId: string },
): Promise<readonly RoleAssignment[]> {
  const member = rowsOf<{ role: string }>(
    await db.execute(
      sql`select role from core.member where organization_id = ${who.orgId}::uuid and user_id = ${who.userId}::uuid limit 1`,
    ),
  );
  const raw = member[0]?.role;
  if (!raw || isSuspendedMembership(raw)) return [];
  const roles = raw.split(',').map((role) => role.trim());
  return (await coreAccess(db as never, who.orgId, who.userId, roles)).assignments;
}

/** Where a warehouse record sits: its client, its warehouse, or both. */
export interface WmsPlace {
  readonly client?: string;
  readonly warehouse?: string;
}

/**
 * The person's warehouse roles for one record the request has already found inside their reach
 * (`assertInScope`). A role from Core keeps its own scope; a kind the record does not sit in is not held
 * against it. The warehouse's own roles carry no scope (the person's client and warehouse lists are the
 * scope), so they are limited to this record's place.
 */
export function wmsRecordAssignments(auth: AuthContext, place: WmsPlace): RoleAssignment[] {
  const open = (['warehouse', 'client'] as const).filter((kind) => place[kind] === undefined);
  const scopes = Object.fromEntries(
    (['warehouse', 'client'] as const).flatMap((kind) => (place[kind] ? [[kind, [place[kind]]]] : [])),
  );
  return (auth.assignments ?? [])
    .filter((assignment) => assignment.app === 'wms')
    .flatMap((assignment) =>
      assignment.scopes ? anyPlace([assignment], 'wms', open) : [{ ...assignment, scopes }],
    );
}

/** The signed in person for the resolver. */
export function panelUser(auth: AuthContext, roles: readonly RoleAssignment[]): Actor {
  return panelActor({ orgId: auth.user.orgId, userId: auth.user.id }, roles);
}

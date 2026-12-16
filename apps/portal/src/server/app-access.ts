/**
 * The person's access in each app with its own per person gate, for the launcher tiles
 * (lib/launcher-access.ts). Read with the same rules the apps and Portal search use, so the tile
 * and the app never disagree: the bridge resolvers for Pulse, Crew and Ledger, and the WMS's own
 * access rule (`@kitstak/db/wms-access`, read in server/wms-access.ts). Only apps the launcher offers this
 * person are read. Any error reads as no access, so a role that cannot be read hides the tile
 * (fail closed).
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import { visibleProjects } from '@kitstak/pm-bridge';
import type { Module } from '@kitstak/entitlements';
import { findWmsTenantSchema } from '@kitstak/db/wms-tenants';
import { maySetUpWmsWarehouse } from '@kitstak/db/wms-access';
import {
  NO_CREW_ACCESS,
  resolveCrewAccess,
  type BridgeExecutor as CrewBridgeExecutor,
} from '@kitstak/crew-bridge';
import { resolveLedgerAccess, type BridgeExecutor as LedgerBridgeExecutor } from '@kitstak/ledger-bridge';
import { resolvePulseAccess, type BridgeExecutor as PulseBridgeExecutor } from '@kitstak/pulse-bridge';
import type { LauncherAppRoles } from '@/lib/launcher-access';
import { db } from './db';
import { wmsWarehouseOpens } from './wms-access';

/** What a throw reads as: no role. */
const NONE = { role: 'none' } as const;

export interface LauncherReader {
  readonly orgId: string;
  readonly userId: string;
  /** The whole `core.member.role` string ('warehouse,billing'). */
  readonly roleString: string;
  /** The org's WMS plan is view only right now. */
  readonly wmsViewOnly: boolean;
}

/**
 * Whether the WMS opens for this person, by the WMS's own rule (`@kitstak/db/wms-access`). With a
 * warehouse: they need an active profile in it. Without one yet: the WMS offers its setup only to
 * an org owner or admin, and not while the plan is view only (setting up is a change); anyone
 * else is told to ask. Only called for an org whose plan holds the WMS.
 */
async function wmsOpens(who: LauncherReader): Promise<boolean> {
  try {
    const schema = await findWmsTenantSchema(db, who.orgId);
    if (!schema)
      return maySetUpWmsWarehouse({
        memberRole: who.roleString,
        entitled: true,
        viewOnly: who.wmsViewOnly,
        schemaName: null,
      });
    return await wmsWarehouseOpens({ db, userId: who.userId }, schema);
  } catch {
    return false;
  }
}

export async function readLauncherAppRoles(
  who: LauncherReader,
  offered: (module: Module) => boolean,
): Promise<LauncherAppRoles> {
  const reader = { orgId: who.orgId, userId: who.userId };
  const [pulse, crew, ledger, wms] = await Promise.all([
    offered('pulse')
      ? resolvePulseAccess(db as unknown as PulseBridgeExecutor, reader).catch(() => NONE)
      : null,
    offered('crew')
      ? resolveCrewAccess(db as unknown as CrewBridgeExecutor, reader).catch(() => NO_CREW_ACCESS)
      : null,
    offered('ledger')
      ? resolveLedgerAccess(db as unknown as LedgerBridgeExecutor, reader).catch(() => NONE)
      : null,
    offered('wms') ? wmsOpens(who) : null,
  ]);
  return {
    pulse: pulse?.role ?? null,
    crew: crew ? { role: crew.role, siteIds: crew.siteIds, linkedPersonId: crew.linkedPersonId } : null,
    ledger: ledger?.role ?? null,
    wms,
  };
}

/** Core grants control tiles too. Never use a legacy org role to count scoped records. */
export async function launcherGrants(orgId: string, userId: string, offered: (app: Module) => boolean) {
  const { usesCoreRoles, resolveAppAssignments } = await import('@kitstak/db/member-roles');
  const modules: Module[] = ['crm', 'projects', 'pulse', 'crew', 'ledger', 'wms'];
  const selected = modules.filter((app) => offered(app) && usesCoreRoles(app));
  const grants = new Map<Module, readonly import('@kitstak/permissions').RoleAssignment[]>();
  await Promise.all(
    selected.map(async (app) => {
      const rows = await resolveAppAssignments(db, { orgId, userId, app }, []).catch(() => []);
      // Projects guests derive their permissions from ownership or membership on a live project.
      const guests = app === 'projects' ? rows.filter((row) => row.role === 'projects.guest') : [];
      const guestProject = guests.length
        ? await db
            .execute<{ id: string }>(
              sql`
            select p.id from pm.projects p
            where p.org_id = ${orgId}::uuid
              and ${visibleProjects({ role: 'guest', grants: guests }, userId)}
            limit 1
          `,
            )
            .then((result) => result.rows[0]?.id)
            .catch(() => undefined)
        : undefined;
      grants.set(
        app,
        rows.filter((row) => {
          const required =
            app === 'projects'
              ? ['project']
              : app === 'crew'
                ? ['site']
                : app === 'wms'
                  ? ['client', 'warehouse']
                  : [];
          const project = row.scopes?.project;
          const related =
            guestProject &&
            row.role === 'projects.guest' &&
            (project === 'all' || project?.includes(guestProject));
          return (
            (row.permissions.length > 0 || related) &&
            required.every((key) => row.scopes?.[key] === 'all' || !!row.scopes?.[key]?.length) &&
            Object.entries(row.scopes ?? {}).every(
              ([k, ids]) => ids === 'all' || (required.includes(k) && ids.length > 0),
            )
          );
        }),
      );
    }),
  );
  return grants;
}

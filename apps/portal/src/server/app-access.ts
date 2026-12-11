/**
 * The person's access in each app with its own per person gate, for the launcher tiles
 * (lib/launcher-access.ts). Read with the same rules the apps and Portal search use, so the tile
 * and the app never disagree: the bridge resolvers for Pulse, Crew and Ledger, and the WMS's own
 * access rule (`@kitstak/db/wms-access`, read in server/wms-access.ts). Only apps the launcher offers this
 * person are read. Any error reads as no access, so a role that cannot be read hides the tile
 * (fail closed).
 */
import 'server-only';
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

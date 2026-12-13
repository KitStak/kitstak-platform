/**
 * KitStak Crew reads for the warehouse (docs/crew/SPEC.md 8.4), through `@kitstak/crew-bridge`.
 * Read only and fail soft: without Crew (not in the org's plan, no `crew` schema in this
 * database, or any error) every answer is empty and the warehouse shows its own names.
 *
 * The crew tables live in the shared database beside `core`, so the reads go through the platform
 * handle, not the warehouse (tenant) handle, and every bridge query filters by the org id.
 */
import { integration, WMS_PROVIDERS } from '@kitstak/capabilities/registry';
import {
  getPeopleForWmsUsers,
  getWhoIsOnSite,
  type BridgeExecutor,
  type CrewOnSitePerson,
} from '@kitstak/crew-bridge';
import { wmsSiblingLevel } from '@/server/auth/entitlements';

/** Where the bridge reads run. Tests hand a fake; the app hands the platform handle. */
export type CrewDbSource = () => Promise<BridgeExecutor>;

const platformSource: CrewDbSource = async () => {
  const { getPlatformDb } = await import('@/server/api/db');
  return (await getPlatformDb()) as unknown as BridgeExecutor;
};

/**
 * Crew may be read for this org (allow-all under ENTITLEMENTS_DEV_ALLOW_ALL). Names and who is on
 * site are display reads, so a view only Crew still answers; only a locked Crew is off (CR-4,
 * F-127). Never throws.
 */
async function crewOpen(orgId: string, db: BridgeExecutor): Promise<boolean> {
  return (await wmsSiblingLevel(db, orgId, ...integration(WMS_PROVIDERS.people, 'read'))) !== 'off';
}

/**
 * Crew names for WMS users: WMS user id to the name Crew knows the person by. Empty when Crew is
 * not there, so callers keep the WMS user name.
 */
export async function crewNamesForWmsUsers(
  orgId: string | null | undefined,
  wmsUserIds: readonly string[],
  source: CrewDbSource = platformSource,
): Promise<ReadonlyMap<string, string>> {
  if (typeof orgId !== 'string' || orgId.length === 0 || wmsUserIds.length === 0) return new Map();
  try {
    const db = await source();
    if (!(await crewOpen(orgId, db))) return new Map();
    const people = await getPeopleForWmsUsers(db, { orgId, wmsUserIds });
    return new Map(
      people
        .filter((person) => person.wmsUserId && person.name)
        .map((person) => [person.wmsUserId as string, person.name]),
    );
  } catch {
    return new Map();
  }
}

/** Rows with a WMS user id and name, with the name swapped for the Crew name where Crew has one. */
export function withCrewNames<T extends { readonly userId: string; readonly user: string }>(
  rows: readonly T[],
  names: ReadonlyMap<string, string>,
): T[] {
  if (names.size === 0) return [...rows];
  return rows.map((row) => {
    const name = names.get(row.userId);
    return name && name !== row.user ? { ...row, user: name } : row;
  });
}

export type CrewOnSiteRead =
  { readonly available: true; readonly people: readonly CrewOnSitePerson[] } | { readonly available: false };

/** Who is clocked in now, optionally at the Crew site tied to one warehouse. `available: false` when Crew is not there. */
export async function crewOnSite(
  orgId: string | null | undefined,
  wmsWarehouseId: string | null = null,
  source: CrewDbSource = platformSource,
): Promise<CrewOnSiteRead> {
  if (typeof orgId !== 'string' || orgId.length === 0) return { available: false };
  try {
    const db = await source();
    if (!(await crewOpen(orgId, db))) return { available: false };
    const answer = await getWhoIsOnSite(db, { orgId, wmsWarehouseId });
    return answer.available ? { available: true, people: answer.rows } : { available: false };
  } catch {
    return { available: false };
  }
}

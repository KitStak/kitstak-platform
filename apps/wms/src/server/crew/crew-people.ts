/**
 * KitStak Crew reads for the warehouse (docs/crew/SPEC.md 8.4), through `@kitstak/crew-bridge`.
 * Read only and fail soft: without Crew (not let in by the preview gate, no `crew` schema in this
 * database, or any error) every answer is empty and the warehouse shows its own names.
 *
 * The crew tables live in the shared database beside `core`, so the reads go through the platform
 * handle, not the warehouse (tenant) handle, and every bridge query filters by the org id.
 */
import { getPeopleForWmsUsers, getWhoIsOnSite, type BridgeExecutor, type CrewOnSitePerson } from '@kitstak/crew-bridge';
import { previewAccess } from '@kitstak/entitlements';

/** Where the bridge reads run. Tests hand a fake; the app hands the platform handle. */
export type CrewDbSource = () => Promise<BridgeExecutor>;

const platformSource: CrewDbSource = async () => {
  const { getPlatformDb } = await import('@/server/api/db');
  return (await getPlatformDb()) as unknown as BridgeExecutor;
};

function crewOpen(orgId: string | null | undefined): orgId is string {
  return typeof orgId === 'string' && orgId.length > 0 && previewAccess('crew', orgId) === 'full';
}

/**
 * Crew names for WMS users: WMS user id to the name Crew knows the person by. Empty when Crew is
 * not there, so callers keep the WMS user name.
 */
export async function crewNamesForWmsUsers(orgId: string | null | undefined, wmsUserIds: readonly string[], source: CrewDbSource = platformSource): Promise<ReadonlyMap<string, string>> {
  if (!crewOpen(orgId) || wmsUserIds.length === 0) return new Map();
  try {
    const people = await getPeopleForWmsUsers(await source(), { orgId, wmsUserIds });
    return new Map(people.filter((person) => person.wmsUserId && person.name).map((person) => [person.wmsUserId as string, person.name]));
  } catch {
    return new Map();
  }
}

/** Rows with a WMS user id and name, with the name swapped for the Crew name where Crew has one. */
export function withCrewNames<T extends { readonly userId: string; readonly user: string }>(rows: readonly T[], names: ReadonlyMap<string, string>): T[] {
  if (names.size === 0) return [...rows];
  return rows.map((row) => {
    const name = names.get(row.userId);
    return name && name !== row.user ? { ...row, user: name } : row;
  });
}

export type CrewOnSiteRead = { readonly available: true; readonly people: readonly CrewOnSitePerson[] } | { readonly available: false };

/** Who is clocked in now, optionally at the Crew site tied to one warehouse. `available: false` when Crew is not there. */
export async function crewOnSite(orgId: string | null | undefined, wmsWarehouseId: string | null = null, source: CrewDbSource = platformSource): Promise<CrewOnSiteRead> {
  if (!crewOpen(orgId)) return { available: false };
  try {
    const answer = await getWhoIsOnSite(await source(), { orgId, wmsWarehouseId });
    return answer.available ? { available: true, people: answer.rows } : { available: false };
  } catch {
    return { available: false };
  }
}

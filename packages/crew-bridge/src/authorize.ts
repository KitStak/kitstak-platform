/**
 * Crew's server check through the central `authorize()` (T-08), deny by default. Server only in practice: it reads
 * the whole permission registry. Layer 1 is the plan gate each request runs first, so it is passed as gated. Site
 * and crew scope are still checked with the data they guard (`seesSite`, a lead's crew).
 */
import { domainAccess } from '@kitstak/capabilities';
import { crewAssignments, crewPermission } from './permissions';
import type { CrewAccess } from './types';

/** Does this person hold the Crew action (`punch:edit`, `self:read`)? */
export function crewAllows(
  reader: { readonly orgId: string; readonly userId: string },
  access: Pick<CrewAccess, 'role' | 'siteIds' | 'linkedPersonId' | 'assignments'>,
  action: string,
): boolean {
  const who = {
    kind: 'session',
    orgId: reader.orgId,
    userId: reader.userId,
    assignments: access.assignments ?? crewAssignments(access),
  } as const;
  return domainAccess('crew', who, crewPermission(action), { orgId: reader.orgId }).allow;
}

export function kioskAllows(
  device: { readonly orgId: string; readonly siteId: string },
  permission: string,
): boolean {
  // The token authenticates a single active device. Its fixed grant is bound
  // to the token's site. The action cannot supply its own grant or site.
  const { orgId, siteId } = device;
  return domainAccess(
    'crew',
    {
      kind: 'kiosk',
      orgId,
      siteId,
      userId: null,
      assignments: [
        { app: 'crew', role: 'kiosk', permissions: ['crew.self.clock'], scopes: { site: [siteId] } },
      ],
    },
    permission,
    { orgId, scope: { site: siteId } },
  ).allow;
}

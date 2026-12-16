/**
 * Pulse's server check through the central `authorize()` (T-08), deny by default. Server only in practice: it
 * reads the whole permission registry. Layer 1 is the plan gate each request runs first, so it is passed as gated.
 */
import { domainAccess } from '@kitstak/capabilities';
import { pulseAssignments, pulsePermission, pulseGrants } from './permissions';
import type { PulseRole } from './types';

/** Does this person hold the Pulse action (`job:manage`, `canSeeMoney`)? */
export function pulseAllows(
  reader: { readonly orgId: string; readonly userId: string },
  role: PulseRole | null | undefined,
  seesMoneySwitch: boolean,
  action: string,
  assignments?: readonly import('@kitstak/permissions/types').RoleAssignment[],
): boolean {
  const who = {
    kind: 'session',
    orgId: reader.orgId,
    userId: reader.userId,
    assignments: assignments ?? pulseAssignments(role, seesMoneySwitch),
  } as const;
  const permission = pulsePermission(action);
  if (assignments && permission === 'pulse.money.read' && !pulseGrants(assignments).seesMoney) return false;
  if (assignments && permission === 'pulse.wages.read' && !pulseGrants(assignments).seesWages) return false;
  return domainAccess('pulse', who, permission, { orgId: reader.orgId }).allow;
}

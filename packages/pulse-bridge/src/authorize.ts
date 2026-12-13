/**
 * Pulse's server check through the central `authorize()` (T-08), deny by default. Server only in practice: it
 * reads the whole permission registry. Layer 1 is the plan gate each request runs first, so it is passed as gated.
 */
import { authorize } from '@kitstak/permissions';
import { pulseAssignments, pulsePermission } from './permissions';
import type { PulseRole } from './types';

/** Does this person hold the Pulse action (`job:manage`, `canSeeMoney`)? */
export function pulseAllows(
  reader: { readonly orgId: string; readonly userId: string },
  role: PulseRole | null | undefined,
  seesMoneySwitch: boolean,
  action: string,
): boolean {
  const who = {
    kind: 'session',
    orgId: reader.orgId,
    userId: reader.userId,
    assignments: pulseAssignments(role, seesMoneySwitch),
  } as const;
  return authorize(who, pulsePermission(action), { orgId: reader.orgId }, { entitlements: 'gated' }).allow;
}

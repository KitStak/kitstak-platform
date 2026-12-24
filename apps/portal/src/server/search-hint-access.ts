import 'server-only';
import type { RoleAssignment } from '@kitstak/permissions';
import { portalAllows } from '@/server/portal-permissions';

/**
 * Whose names a person may be shown as hints. The shared customer list is for the people who run the
 * organization: a person tied to one client, site or warehouse is never shown it. Pulse clients are for
 * a person whose Pulse tile is live (`live`) and, with Core roles on, who may read Pulse.
 */
export async function searchHintAccess(
  org: { readonly id: string; readonly roleString: string },
  userId: string,
  pulse: { readonly live: boolean; readonly grants?: readonly RoleAssignment[] },
): Promise<{ directory: boolean; pulse: boolean }> {
  return {
    directory: await portalAllows(org, userId, 'core.org.update'),
    pulse: pulse.live && (pulse.grants?.some((a) => a.permissions.includes('pulse.workspace.read')) ?? true),
  };
}

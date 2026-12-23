/**
 * Re-checks a stream subscriber with the access steps `withApi` ran at connect: the session or
 * API token is still valid, the person is still an active member of the organization, the role
 * still holds the route permission, and the board or dashboard is still visible (`stillVisible`).
 * Not checked again: the forced password change, the IP allow-list and the plan gate. A stream
 * carries change hints only, and the next request the client makes meets all three.
 * `createBoardEventStream` calls the result before it delivers events and on every heartbeat, and
 * closes the stream on anything but true.
 *
 * It runs in its own request scope, so the session lookup is not bound to the organization the
 * connect resolved, exactly as on a fresh request.
 */
import 'server-only';
import { runRequest } from '@kitstak/db/request-pool';
import { findOrgMembership, getSessionFromHeaders } from '@/server/auth/session';
import { db } from '@/server/db';
import type { Permission } from '@/server/rbac';
import { crmAllows } from '@/server/rbac/authorize';
import { authenticateApiToken } from '@/server/services/admin-token-auth';
import { serviceContext, type ServiceContext } from '@/server/services/context';

export interface StreamSubscriber {
  readonly headers: Headers;
  readonly orgId: string;
  readonly userId: string;
  readonly permission: Permission;
  /** Throws (as at connect) when the board or dashboard is gone or no longer visible. */
  readonly stillVisible?: (service: ServiceContext) => Promise<boolean | void>;
}

export function streamRevalidator(subscriber: StreamSubscriber): () => Promise<boolean> {
  const { headers, orgId, userId, permission } = subscriber;
  return runRequest(async (): Promise<boolean> => {
    // Throws for a revoked or expired token; the stream treats a throw as a refusal.
    const token = await authenticateApiToken(headers);
    const session = token?.session ?? (await getSessionFromHeaders(headers));
    if (!session || session.user.id !== userId) return false;
    const membership = await findOrgMembership(userId, orgId, 'crm');
    if (!membership || membership.organization.id !== orgId) return false;
    if (token && (token.orgId !== orgId || !token.permissions.has(permission))) return false;
    if (!crmAllows({ orgId, userId }, membership.roles, permission, membership.assignments)) return false;
    if (!subscriber.stillVisible) return true;
    const covered = token?.permissions;
    const org = covered
      ? { ...membership, permissions: membership.permissions.filter((held) => covered.has(held)) }
      : membership;
    const visible = await subscriber.stillVisible(serviceContext({ db, org, user: { id: userId } }));
    return visible !== false;
  });
}

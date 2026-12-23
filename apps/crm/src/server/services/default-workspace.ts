/**
 * The default CRM workspace for an organization that has none (T-26, LIFE-01).
 *
 * An org made in the CRM gets its workspace from `completeOnboarding`. An org made in the Portal
 * that later gets the CRM arrives with no workspace at all, so Home offers one step: "Set up
 * your workspace". It builds the same connected workspace onboarding builds (template boards
 * and the sales dashboard), without sample data, because this org belongs to real people.
 *
 * It is an explicit write (POST /setup-guide/workspace), never a side effect of a read, so the
 * plan gate, the permission check, the rate limit and the audit log of `withApi` all apply and
 * a view only plan makes nothing.
 *
 * Safe when two requests arrive at once: the check and the insert run in one transaction under
 * an advisory lock keyed on the org, so the second request waits, then finds the workspace the
 * first one made. The table has no unique key to lean on (an org may have many workspaces).
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { workspaces } from '@/server/db/schema';
import { ForbiddenError } from '@/server/http/errors';
import { publish } from '@/server/realtime/publisher';
import { contextHasPermission, type Permission } from '@/server/rbac/permissions';
import { assertCreationAllowed } from './admin-org';
import { inTransaction, type ServiceContext } from './context';
import { provisionCrmWorkspace } from './onboarding';

/** Same name the onboarding wizard suggests. */
export const DEFAULT_WORKSPACE_NAME = 'Sales CRM';

/** The workspace comes with boards, so both rights are needed (as for the CRM suite install). */
const REQUIRED_PERMISSIONS: readonly Permission[] = ['workspace:write', 'board:create'];

export interface DefaultWorkspaceDto {
  readonly workspaceId: string;
  /** False when the org already had a workspace and nothing was made. */
  readonly created: boolean;
}

function holdsRequiredPermissions(ctx: ServiceContext): boolean {
  return REQUIRED_PERMISSIONS.every((permission) => contextHasPermission(ctx, permission));
}

/** True when this person may set up the default workspace (permissions and the org's creation rule). */
export async function canSetUpDefaultWorkspace(ctx: ServiceContext): Promise<boolean> {
  if (!holdsRequiredPermissions(ctx)) return false;
  try {
    await assertCreationAllowed(ctx, 'workspace');
    // The default workspace comes with boards, so the org's board rule counts too.
    await assertCreationAllowed(ctx, 'board');
    return true;
  } catch (error: unknown) {
    if (error instanceof ForbiddenError) return false;
    throw error;
  }
}

/** Make the default workspace when the org has none. Returns the one it has otherwise. */
export async function ensureDefaultWorkspace(ctx: ServiceContext): Promise<DefaultWorkspaceDto> {
  if (!holdsRequiredPermissions(ctx)) {
    throw new ForbiddenError('Ask an owner or admin to set up the workspace');
  }
  return inTransaction(ctx, async (tx) => {
    await tx.db.execute(sql`select pg_advisory_xact_lock(hashtext(${`crm-default-workspace:${tx.orgId}`}))`);
    const [existing] = await tx.db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.orgId, tx.orgId), isNull(workspaces.deletedAt)))
      .orderBy(asc(workspaces.position), asc(workspaces.id))
      .limit(1);
    if (existing) return { workspaceId: existing.id, created: false };
    await assertCreationAllowed(tx, 'workspace');
    await assertCreationAllowed(tx, 'board');
    const provisioned = await provisionCrmWorkspace(tx, {
      workspaceName: DEFAULT_WORKSPACE_NAME,
      withSampleData: false,
    });
    await publish(tx.db, {
      type: 'workspace.changed',
      orgId: tx.orgId,
      ids: [provisioned.workspaceId],
      actorId: tx.userId,
    });
    return { workspaceId: provisioned.workspaceId, created: true };
  });
}

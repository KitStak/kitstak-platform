import { withApi } from '@/server/api';
import { ensureDefaultWorkspace } from '@/server/services/default-workspace';
import { emptyBody, svc } from '../../_lib/route-helpers';

/**
 * "Set up your workspace" on Home: the default CRM workspace for an org that has none (an org
 * made in the Portal). A write like any other: refused in view only, and made once however many
 * requests arrive.
 */
export const POST = withApi(
  {
    permission: 'workspace:write',
    rateLimit: 'heavy',
    body: emptyBody,
    audit: {
      action: 'workspace.default_set_up',
      target: (ctx) => ({ type: 'workspace', id: (ctx.data as { workspaceId: string }).workspaceId }),
      metadata: (ctx) => ({ created: (ctx.data as { created: boolean }).created }),
    },
  },
  async (ctx) => ensureDefaultWorkspace(svc(ctx)),
);

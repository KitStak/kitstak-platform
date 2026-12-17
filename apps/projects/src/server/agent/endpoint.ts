/**
 * The Projects agent endpoint: `@kitstak/db/agent-endpoint` with this app's actions, transaction and
 * errors (docs/integration/AGENT_WRITE_API.md section 3).
 */
import { runRequest } from '@kitstak/db/request-pool';
import 'server-only';
import { OPERATION_CHECKS } from './operation-checks';
import { revalidatePath } from 'next/cache';
import { createAgentEndpoint } from '@kitstak/db/agent-endpoint';
import { toActionError } from '@/server/actions/_action';
import { db, getDb } from '@/server/db';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { isDomainError } from '@/server/errors';
import { assertPlanAllows } from '@/server/plan-gate';
import { tokenContext } from '@/server/session';
import { AGENT_ACTIONS } from './actions';

const endpoint = createAgentEndpoint<DomainContext>({
  app: 'projects',
  actions: AGENT_ACTIONS,
  checks: OPERATION_CHECKS,
  withCore: (work) => work(db),
  caller: async (userId, orgId) => {
    const context = await tokenContext(userId, orgId);
    return (
      context && {
        ctx: toDomainContext(context),
        org: context.org,
        user: context.user,
        role: context.orgRole,
      }
    );
  },
  assertPlan: assertPlanAllows,
  read: (_caller, work) => work(),
  write: (_caller, work, options) => runUnitOfWork(getDb(), work, options),
  describeError: (error) => {
    const { code, message, fields } = toActionError(error);
    return {
      status: isDomainError(error) ? error.status : code === 'VALIDATION' ? 422 : 500,
      code,
      message,
      fields,
    };
  },
  afterWrite: () => revalidatePath('/', 'layout'),
});

export const runAgentAction = runRequest(endpoint.run);
export const describeAgent = runRequest(endpoint.describe);

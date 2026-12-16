/**
 * The Ledger agent endpoint: `@kitstak/db/agent-endpoint` with this app's actions, transaction and
 * errors (docs/integration/AGENT_WRITE_API.md sections 3 and 13). Every action runs inside `withOrg`,
 * so the database guard ties it to the token's workspace.
 */
import 'server-only';
import { OPERATION_CHECKS } from './operation-checks';
import { revalidatePath } from 'next/cache';
import { createAgentEndpoint } from '@kitstak/db/agent-endpoint';
import { asLoginRole } from '@kitstak/db/login-role';
import { toActionError } from '@/server/actions/_action';
import { db, getDb } from '@/server/db';
import { asSystem, DB_GUARD_ROLE, withOrg } from '@/server/db/scope';
import { runUnitOfWork } from '@/server/db/unit-of-work';
import { toDomainContext, type DomainContext } from '@/server/domain/_shared';
import { asDomainError } from '@/server/domain/posting';
import { assertPlanAllows } from '@/server/plan-gate';
import { isDomainError } from '@/server/errors';
import { tokenContext } from '@/server/session';
import { AGENT_ACTIONS } from './actions';

const endpoint = createAgentEndpoint<DomainContext>({
  app: 'ledger',
  actions: AGENT_ACTIONS,
  checks: OPERATION_CHECKS,
  withCore: (work) => asSystem('platform API tokens and their log live in core', () => work(db)),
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
  // The plan gate asks about the org of the token: Ledger must be in its plan.
  assertPlan: (orgId, kind) => assertPlanAllows({ id: orgId }, kind),
  read: (caller, work) => withOrg(caller.org.id, work),
  write: (caller, work, { beforeCommit, ...options }) =>
    withOrg(caller.org.id, () =>
      runUnitOfWork(getDb(), work, {
        ...options,
        beforeCommit: (tx, output) => asLoginRole(tx, DB_GUARD_ROLE, () => beforeCommit(tx, output)),
      }),
    ),
  describeError: (found) => {
    const error = asDomainError(found);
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

export const runAgentAction = endpoint.run;
export const describeAgent = endpoint.describe;

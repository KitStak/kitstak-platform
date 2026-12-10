/** `POST /api/ops/tasks/execute` — executes tasks into a target location/LP (all or nothing). */
import { defineRoute } from '@/server/api/define-route';
import { tasks } from '@/server/domain';
import { domainCtx } from '@/server/repositories/platform-common';
import { TASK_PERMISSIONS, taskExecuteSchema } from '@/server/repositories/platform-ops';
import { assertNoPackingTasks } from '@/server/repositories/tasks';

export const POST = defineRoute({
  permission: TASK_PERMISSIONS.execute,
  body: taskExecuteSchema,
  handler: async ({ db, auth, actor, body }) => {
    const ctx = domainCtx(actor, auth);
    // Packing is done at the packing station, which records the packages (F-79).
    await assertNoPackingTasks(db, ctx, body.taskIds);
    return await tasks.execute(db, ctx, body);
  },
});

/**
 * `GET /api/returns/code-mode`: `{ manual }`, true when Settings › Auto code generation keeps RMA
 * codes manual (the RMA forms then require a code instead of taking the next one).
 */
import { defineRoute } from '@/server/api/define-route';
import { sequences } from '@/server/domain';
import { RETURN_PERMISSIONS } from '@/server/repositories/returns';

export const GET = defineRoute({
  permission: [RETURN_PERMISSIONS.createRma, RETURN_PERMISSIONS.receive],
  handler: async ({ db }) => ({ manual: !(await sequences.autoGenerates(db, 'rma')) }),
});

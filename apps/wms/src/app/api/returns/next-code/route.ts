/**
 * `GET /api/returns/next-code`: `{ code }`, the next automatic RMA code, or null when Settings ›
 * Auto code generation keeps RMA codes manual (the RMA forms then ask for one).
 */
import { defineRoute } from '@/server/api/define-route';
import { nextRmaCode, RETURN_PERMISSIONS } from '@/server/repositories/returns';

export const GET = defineRoute({
  permission: [RETURN_PERMISSIONS.createRma, RETURN_PERMISSIONS.receive],
  handler: async ({ db }) => ({ code: await nextRmaCode(db) }),
});

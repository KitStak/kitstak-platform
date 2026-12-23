/** `GET /api/printouts/[id]/change-log` — Printout Change Log. */
import { defineRoute } from '@/server/api/define-route';
import { idParamsSchema } from '@/server/repositories/platform-common';
import { printoutChangeLog } from '@/server/repositories/printouts';
import { changeLogPageSchema } from '@/server/repositories/users-shared';

export const GET = defineRoute({
  permission: ['settings.printouts_labels.change_log', 'settings.printouts_labels.view'],
  params: idParamsSchema,
  query: changeLogPageSchema,
  handler: async ({ db, auth, params, query }) => await printoutChangeLog(db, auth, params.id, query),
});

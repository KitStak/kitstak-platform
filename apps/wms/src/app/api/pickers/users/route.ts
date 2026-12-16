/** `GET /api/pickers/users?q=&mode=&limit=&ids=&warehouseId=&clientId=` — scoped picker options. */
import { defineRoute } from '@/server/api/define-route';
import { allows } from '@/server/auth/permissions';
import { pickerQuerySchema, userOptions } from '@/server/repositories/platform-pickers';

export const GET = defineRoute({
  permission: ['settings.users.view', 'automation.workflows.view', 'reports.user_performance_report.view'],
  query: pickerQuerySchema,
  handler: async ({ db, auth, query }) =>
    await userOptions(db, auth.viewScope, query, allows(auth, ['settings.users.view'])),
});

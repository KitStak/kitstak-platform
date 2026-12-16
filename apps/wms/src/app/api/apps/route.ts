/** `GET /api/apps` — every app with activation state, settings and the catalog presentation. */
import { defineRoute } from '@/server/api/define-route';
import { listApps } from '@/server/repositories/apps';

export const GET = defineRoute({
  permission: ['settings.add_ons.view', 'settings.company_settings.view'],
  handler: async ({ db }) => await listApps(db),
});

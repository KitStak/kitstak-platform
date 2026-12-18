/** `GET /api/crm/accounts?q=` (or `?id=` for one account): KitStak CRM accounts by name, for the "Link to CRM" and "Start from a CRM account" pickers (F-68, F-29). */
import { z } from 'zod';
import { requirePickerProvider } from '@/server/auth/entitlements';
import { defineRoute } from '@/server/api/define-route';
import { searchCrmAccounts } from '@/server/crm/accounts';

export const GET = defineRoute({
  permission: 'settings.clients.view',
  query: z.object({ q: z.string().trim().max(100).optional(), id: z.uuid().optional() }),
  handler: async ({ db, auth, query }) => {
    // The standalone wizard uses the unfiltered request to discover and hide the CRM step.
    if (query.id || query.q) await requirePickerProvider(db, auth.user.orgId, 'accounts');
    return await searchCrmAccounts(db, auth, query.q ?? '', query.id);
  },
});

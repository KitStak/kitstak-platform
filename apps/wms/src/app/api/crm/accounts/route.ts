/** `GET /api/crm/accounts?q=` (or `?id=` for one account): KitStak CRM accounts by name, for the "Link to CRM" and "Start from a CRM account" pickers (F-68, F-29). */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { searchCrmAccounts } from '@/server/crm/accounts';

export const GET = defineRoute({
  permission: 'settings.clients.view',
  query: z.object({ q: z.string().trim().max(100).optional(), id: z.uuid().optional() }),
  // Unfiltered requests discover and hide the CRM step in the standalone client wizard.
  pickerProvider: ({ id, q }) => (id || q?.trim() ? 'accounts' : null),
  handler: async ({ db, auth, query }) => await searchCrmAccounts(db, auth, query.q ?? '', query.id),
});

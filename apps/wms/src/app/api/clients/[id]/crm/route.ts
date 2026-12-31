/**
 * `GET /api/clients/:id/crm`: the KitStak CRM accounts linked to this client (shared core customer).
 * `POST` `{ itemId }`: link a CRM account to this client, the same link the CRM's "Linked WMS
 * client" field makes (fix list F-68).
 */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { getClientCrm, linkCrmAccount } from '@/server/crm/accounts';

const params = z.object({ id: z.uuid() });

export const GET = defineRoute({
  permission: 'settings.clients.view',
  params,
  handler: async ({ db, auth, params }) => await getClientCrm(db, auth, params.id),
});

export const POST = defineRoute({
  permission: 'settings.clients.edit',
  params,
  body: z.object({ itemId: z.uuid() }),
  handler: async ({ db, auth, params, body, audit }) => {
    const linked = await linkCrmAccount(db, auth, params.id, body.itemId);
    await audit({
      action: 'client.crm_linked',
      entity: 'client',
      entityId: params.id,
      detail: { itemId: body.itemId },
    });
    return linked;
  },
});

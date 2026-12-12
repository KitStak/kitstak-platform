/**
 * `POST /api/inventory/transfer-product/bulk` `{ items: [{ inventoryId, target, version? }], note? }`:
 * move every free unit of each selected row, each to its own destination (F-24). One request;
 * each row runs in its own savepoint, so a failing row is reported and the rest still move.
 */
import { defineRoute } from '@/server/api/define-route';
import { bulkTransferProduct, bulkTransferProductSchema } from '@/server/repositories/inventory-commands';
import { domainCtx } from '@/server/repositories/platform-common';
import { INVENTORY_PERMISSIONS as P } from '@/lib/grid-defs/inventory/permissions';

export const POST = defineRoute({
  permission: P.transferProduct,
  body: bulkTransferProductSchema,
  handler: async ({ db, auth, actor, body }) => await bulkTransferProduct(db, domainCtx(actor, auth), body),
});

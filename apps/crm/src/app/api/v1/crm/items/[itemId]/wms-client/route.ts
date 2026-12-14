import { withApi } from '@/server/api';
import { getDealWmsClient, startShipment } from '@/server/services/deal-wms-client';
import { svc, uuidParams } from '../../../../_lib/route-helpers';

const params = uuidParams('itemId');

/** F-29: the WMS client of a won deal's account, or a link to start one from it (read only). */
export const GET = withApi({ permission: 'item:read', params }, (ctx) =>
  getDealWmsClient(svc(ctx), ctx.params.itemId),
);

export const POST = withApi({ permission: 'item:write', params }, (ctx) =>
  startShipment(svc(ctx), ctx.params.itemId),
);

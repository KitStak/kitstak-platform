import { withApi } from '@/server/api';
import { getItemWmsActivity } from '@/server/services/wms-activity';
import { svc, uuidParams } from '../../../../_lib/route-helpers';

const params = uuidParams('itemId');

/** Recent warehouse orders and shipments of the WMS client linked to this deal or account (read only). */
export const GET = withApi({ permission: 'item:read', params }, (ctx) =>
  getItemWmsActivity(svc(ctx), ctx.params.itemId),
);

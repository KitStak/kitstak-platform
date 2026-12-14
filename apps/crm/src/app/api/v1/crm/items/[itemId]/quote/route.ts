import { z } from 'zod';
import { withApi } from '@/server/api';
import { quote } from '@/server/services/quotes';
import { svc, uuidParams } from '../../../../_lib/route-helpers';
const params = uuidParams('itemId');
const body = z
  .object({
    customerId: z.uuid(),
    title: z.string().max(500),
    currency: z.string().length(3),
    totalCents: z.string().regex(/^[1-9][0-9]{0,18}$/),
    estimateNumber: z.string().trim().max(100).optional(),
  })
  .strict();
export const GET = withApi({ permission: 'item:write', params }, (ctx) => quote(svc(ctx), ctx.params.itemId));
export const POST = withApi({ permission: 'item:write', params, body }, (ctx) =>
  quote(svc(ctx), ctx.params.itemId, ctx.body),
);

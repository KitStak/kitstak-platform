/**
 * `GET /api/orders/code-check?code=&excludeId=`: `{ code, available, suggested }`; no code = next
 * sequence value. `suggested` is null when Settings › Auto code generation keeps SO codes manual.
 */
import { z } from 'zod';
import { defineRoute } from '@/server/api/define-route';
import { ORDER_PERMISSIONS } from '@/lib/grid-defs/orders/shipment-orders';
import { sequences } from '@/server/domain';
import { codeAvailable, peekOrderCode } from '@/server/repositories/orders-commands';

export const GET = defineRoute({
  permission: [ORDER_PERMISSIONS.create, ORDER_PERMISSIONS.edit],
  query: z.object({ code: z.string().trim().max(50).optional(), excludeId: z.string().max(64).optional() }),
  handler: async ({ db, query }) => {
    const suggested = (await sequences.autoGenerates(db, 'so')) ? await peekOrderCode(db) : null;
    const code = query.code || suggested;
    if (!code) return { code: null, available: true, suggested };
    return { code, available: await codeAvailable(db, code, query.excludeId), suggested };
  },
});

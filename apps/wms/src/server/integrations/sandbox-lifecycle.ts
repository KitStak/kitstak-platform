import { z } from 'zod';
import type { ChannelAdapter, ChannelConnectionRow } from './channel-adapter';
import { toOrder } from './shopify';

// Preview sandbox stores can replay the same checkout before and after merchant changes.
// The phase is explicit so a failed download can be retried without advancing the feed.
const lifecycle = z.object({
  sku: z.string().trim().min(1).max(100),
  kitSku: z.string().trim().min(1).max(100),
  phase: z.enum(['placed', 'adjusted']).default('placed'),
});

export function lifecycleFeed(c: ChannelConnectionRow, adapter: ChannelAdapter): ChannelAdapter {
  if (
    process.env.VERCEL_ENV !== 'preview' ||
    c.distribution !== 'API' ||
    c.credentialsEnc ||
    c.provider !== 'shopify'
  )
    return adapter;
  const config = z.object({ sandboxLifecycle: lifecycle }).safeParse(c.settings);
  if (!config.success) return adapter;
  const { sku, kitSku, phase } = config.data.sandboxLifecycle;
  const changed = phase === 'adjusted';
  const orders = () =>
    ['cancel', 'edit', 'refund', 'kit'].map((action, index) => {
      const id = 'sandbox-' + c.id + '-' + index;
      const created = new Date(c.createdAt).toISOString();
      const updated = changed ? new Date(c.updatedAt).toISOString() : created;
      const cancel = changed && action === 'cancel';
      const refund = changed && action === 'refund';
      const units = action === 'kit' ? 1 : 2;
      const current = cancel ? 0 : changed && action === 'edit' ? 3 : units;
      const line = {
        sku: action === 'kit' ? kitSku : sku,
        product_id: index + 1,
        title: action,
        quantity: units,
        current_quantity: current,
        fulfillable_quantity: refund ? 0 : current,
        price: '10.00',
      };
      return toOrder({
        id,
        name: '#SBX-' + c.id.slice(0, 8) + '-' + action,
        created_at: created,
        updated_at: updated,
        location_id: 'sbx-loc-main',
        line_items: [line],
        shipping_address: {
          first_name: 'Sandbox',
          last_name: action,
          address1: '100 Test Avenue',
          city: 'Chicago',
          province_code: 'IL',
          zip: '60601',
        },
        financial_status: cancel || refund ? 'refunded' : 'paid',
        cancelled_at: cancel ? updated : null,
        cancel_reason: cancel ? 'customer' : null,
        current_total_price: cancel ? 0 : current * 10 + 4.25,
        current_total_discounts: cancel ? 0 : 2,
        current_total_tax: cancel ? 0 : 1.25,
        shipping_lines: [{ title: 'Express', price: cancel ? '0.00' : '5.00' }],
        refunds: refund
          ? [
              {
                id: id + '-refund',
                created_at: updated,
                refund_line_items: ['return', 'no_restock'].map((restock_type) => ({
                  restock_type,
                  line_item: line,
                  quantity: 1,
                })),
              },
            ]
          : [],
      });
    });
  return {
    ...adapter,
    reconcilesExistingOrders: true,
    async fetchOrders(ctx, since) {
      return ctx.simulateError ? adapter.fetchOrders(ctx, since) : orders();
    },
    async fetchOrdersById(ctx, ids) {
      const known = orders().filter((o) => ids.includes(o.id));
      const rest = ids.filter((id) => !known.some((o) => o.id === id));
      return rest.length ? [...known, ...(await adapter.fetchOrdersById(ctx, rest))] : known;
    },
  };
}

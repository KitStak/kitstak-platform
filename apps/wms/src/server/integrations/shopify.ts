/**
 * Shopify Admin API adapter (M12). Custom App: Access Token, or Client ID & Secret exchanged
 * through the client-credentials grant. REST calls use API version 2024-10; validation uses the
 * GraphQL endpoint when the connection is set to GraphQL. Credentials stay server-side.
 */
import {
  ChannelApiError,
  arr,
  fetchJson,
  num,
  rec,
  strOrNull,
  type AdapterContext,
  type ChannelAdapter,
  type ChannelLocation,
  type ChannelOrder,
  type ChannelRefund,
} from './channel-adapter';
import type { Credentials } from './crypto';

const VERSION = '2024-10';

export function shopDomain(storeName: string): string {
  const s = storeName
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return s.includes('.') ? s : `${s}.myshopify.com`;
}

export const SHOPIFY_CREDENTIALS_REFUSED =
  'Shopify refused the app credentials. Check the Client ID and Secret and that the app is installed on the store.';

async function accessToken(domain: string, creds: Credentials | null): Promise<string> {
  if (creds?.accessToken) return creds.accessToken;
  if (creds?.clientId && creds.clientSecret) {
    let body: Record<string, unknown>;
    try {
      body = rec(
        await fetchJson(`https://${domain}/admin/oauth/access_token`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
            grant_type: 'client_credentials',
          }),
        }),
      );
    } catch (error) {
      // Shopify answers a bad Client ID / Secret (or an app that is not installed) with a 4xx
      // HTML page. Operators get one plain sentence; the raw reply stays in the server log (F-55).
      if (error instanceof ChannelApiError && error.status >= 400 && error.status < 500) {
        console.warn(`[shopify] token request for ${domain} failed: ${error.message}`);
        throw new ChannelApiError(SHOPIFY_CREDENTIALS_REFUSED, 401, { plain: true });
      }
      throw error;
    }
    const token = strOrNull(body.access_token);
    if (!token) throw new ChannelApiError(SHOPIFY_CREDENTIALS_REFUSED, 401, { plain: true });
    return token;
  }
  throw new ChannelApiError(
    'No Shopify credentials are stored for this connection; reconnect the store',
    401,
  );
}

async function api(
  domain: string,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  return rec(
    await fetchJson(`https://${domain}/admin/api/${VERSION}/${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-shopify-access-token': token,
        ...(init.headers ?? {}),
      },
    }),
  );
}

/**
 * Shopify's numeric order id. The runtime hands over the store order number ("#1001") for orders
 * that were downloaded normally, so anything that is not already an id is looked up by name.
 * Stores with a blank order prefix have all-digit names ("1001"); real ids are far longer, so
 * short digit strings are treated as names.
 */
const ORDER_ID_PATTERN = /^(?:gid:\/\/shopify\/Order\/)?(\d{10,})$/;

async function resolveOrderId(domain: string, token: string, ref: string): Promise<string | null> {
  const id = ORDER_ID_PATTERN.exec(ref)?.[1];
  if (id) return id;
  const q = new URLSearchParams({ name: ref, status: 'any', fields: 'id,name' });
  const match = arr((await api(domain, token, `orders.json?${q.toString()}`)).orders)
    .map(rec)
    .find((o) => String(o.name) === ref);
  return match ? String(match.id) : null;
}

/**
 * A price-only edit: no line quantity changed since checkout, yet the item subtotal did (a discount
 * added or removed in an order edit). Once any quantity changed, subtotal moves with it and a price
 * change can no longer be told apart, so quantity edits are left to the line comparison.
 */
function priceEdit(o: Record<string, unknown>): { from: number; to: number } | null {
  if (o.subtotal_price == null || o.current_subtotal_price == null) return null;
  const sameQty = arr(o.line_items)
    .map(rec)
    .every((l) => num(l.current_quantity, num(l.quantity)) === num(l.quantity));
  if (!sameQty) return null;
  const from = Math.round(num(o.subtotal_price) * 100) / 100;
  const to = Math.round(num(o.current_subtotal_price) * 100) / 100;
  return from === to ? null : { from, to };
}

const cents = (n: number): number => Math.round(n * 100) / 100;

/**
 * Shipping, discount and tax of the order as it stands now (F-50). Shopify's total is item
 * subtotal - discounts + shipping + tax; discounts include any shipping discount, so shipping is
 * the shipping lines' full price. With tax-inclusive prices the tax is already in the item
 * prices, so it is not added again.
 */
function orderMoney(o: Record<string, unknown>) {
  const shippingLines = arr(o.shipping_lines)
    .map(rec)
    .filter((l) => l.is_removed !== true);
  return {
    shippingAmount: cents(shippingLines.reduce((sum, l) => sum + num(l.price), 0)),
    discountAmount: cents(num(o.current_total_discounts, num(o.total_discounts))),
    taxAmount: o.taxes_included === true ? 0 : cents(num(o.current_total_tax, num(o.total_tax))),
    shippingMethod:
      shippingLines
        .map((l) => strOrNull(l.title) ?? strOrNull(l.code))
        .filter(Boolean)
        .join(' + ') || null,
  };
}

/**
 * Refund lines on units that already left the store's stock (F-49). Shopify's restock_type says
 * what happened to the units: `return` / `legacy_restock` put them back in stock (the customer
 * sends them back), `no_restock` refunds money only, `cancel` cancels unfulfilled units (an order
 * edit, handled with the order lines, so left out here).
 */
function refunds(o: Record<string, unknown>): ChannelRefund[] {
  return arr(o.refunds)
    .map(rec)
    .map((r) => ({
      id: String(r.id ?? ''),
      createdAt: String(r.created_at ?? ''),
      note: strOrNull(r.note),
      lines: arr(r.refund_line_items)
        .map(rec)
        .filter((l) => l.restock_type !== 'cancel' && num(l.quantity) > 0)
        .map((l) => {
          const item = rec(l.line_item);
          return {
            sku: strOrNull(item.sku),
            title: String(item.title ?? item.name ?? 'Item'),
            quantity: num(l.quantity),
            restock: l.restock_type === 'return' || l.restock_type === 'legacy_restock',
          };
        }),
    }))
    .filter((r) => r.id && r.lines.length > 0);
}

export function toOrder(o: Record<string, unknown>): ChannelOrder {
  const ship = rec(o.shipping_address);
  const lines = arr(o.line_items)
    .map(rec)
    .map((l) => {
      // `quantity` never changes after checkout; order edits and refunds that remove items only
      // lower `current_quantity` (and `fulfillable_quantity`), so the current figure is the truth.
      const quantity = num(l.current_quantity, num(l.quantity));
      return {
        sku: strOrNull(l.sku),
        title: String(l.title ?? l.name ?? 'Item'),
        quantity,
        price: num(l.price),
        requiresShipping: l.requires_shipping !== false,
        isCustom: !l.product_id,
        fulfilledQuantity: Math.max(0, quantity - num(l.fulfillable_quantity, quantity)),
      };
    });
  const hasShip = Object.keys(ship).length > 0;
  return {
    id: String(o.id),
    number: String(o.name ?? o.order_number ?? o.id),
    createdAt: String(o.created_at ?? new Date().toISOString()),
    updatedAt: String(o.updated_at ?? o.created_at ?? new Date().toISOString()),
    financialStatus: String(o.financial_status ?? ''),
    tags: String(o.tags ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    email: strOrNull(o.email),
    locationId: strOrNull(o.location_id),
    hasFulfillmentOrders: true,
    shipTo: hasShip
      ? {
          name:
            [ship.first_name, ship.last_name].filter(Boolean).join(' ') || String(ship.name ?? 'Customer'),
          firstName: strOrNull(ship.first_name),
          lastName: strOrNull(ship.last_name),
          company: strOrNull(ship.company),
          line1: String(ship.address1 ?? ''),
          line2: strOrNull(ship.address2),
          city: String(ship.city ?? ''),
          state: strOrNull(ship.province_code ?? ship.province),
          zip: String(ship.zip ?? ''),
          country: String(ship.country ?? 'United States'),
          phone: strOrNull(ship.phone),
        }
      : null,
    lines,
    totalPrice: num(o.current_total_price, num(o.total_price)),
    note: strOrNull(o.note),
    isGift: false,
    cancelledAt: strOrNull(o.cancelled_at),
    cancelReason: strOrNull(o.cancel_reason),
    priceEdit: priceEdit(o),
    ...orderMoney(o),
    refunds: refunds(o),
    raw: o,
  };
}

export const shopifyAdapter: ChannelAdapter = {
  key: 'shopify',
  reconcilesExistingOrders: true,
  async validate(ctx) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    if (ctx.connection.apiVersion === 'GraphQL') {
      const res = rec(
        await fetchJson(`https://${domain}/admin/api/${VERSION}/graphql.json`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-shopify-access-token': token },
          body: JSON.stringify({ query: '{ shop { name } locations(first: 50) { nodes { id name } } }' }),
        }),
      );
      const data = rec(res.data);
      const locations: ChannelLocation[] = arr(rec(data.locations).nodes)
        .map(rec)
        .map((l) => ({ id: String(l.id).split('/').pop() ?? String(l.id), name: String(l.name) }));
      return { ok: true, message: `Connected to ${String(rec(data.shop).name ?? domain)}`, locations };
    }
    const shop = rec((await api(domain, token, 'shop.json')).shop);
    const locations = arr((await api(domain, token, 'locations.json')).locations)
      .map(rec)
      .map((l) => ({ id: String(l.id), name: String(l.name) }));
    return { ok: true, message: `Connected to ${String(shop.name ?? domain)}`, locations };
  },
  async fetchOrders(ctx: AdapterContext, since) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    // status=any: an order cancelled since the last run must come back so its WMS order is
    // cancelled too (status=open silently dropped it, F-47). Unfulfilled covers null and partial.
    // Once there is a last run, fulfilled orders changed since then come back too, but only those
    // with a refund on shipped units are kept: a post-ship refund must reach the shipped WMS
    // order (F-49). The first run only needs orders that still have something to ship.
    const q = new URLSearchParams({ status: 'any', limit: '250' });
    if (since) q.set('updated_at_min', since);
    else q.set('fulfillment_status', 'unfulfilled');
    return arr((await api(domain, token, `orders.json?${q.toString()}`)).orders)
      .map(rec)
      .filter(
        (o) => o.fulfillment_status == null || o.fulfillment_status === 'partial' || refunds(o).length > 0,
      )
      .map(toOrder);
  },
  async fetchOrdersById(ctx, ids) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    const clean = ids.map((i) => i.split('/').pop() ?? i).filter((i) => /^\d+$/.test(i));
    if (clean.length === 0) return [];
    return arr((await api(domain, token, `orders.json?status=any&ids=${clean.join(',')}`)).orders)
      .map(rec)
      .map(toOrder);
  },
  async fetchProducts(ctx) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    const products = arr((await api(domain, token, 'products.json?limit=250')).products).map(rec);
    return products.flatMap((p) =>
      arr(p.variants)
        .map(rec)
        .map((v) => ({
          id: `${String(v.id)}:${String(v.inventory_item_id ?? '')}`,
          sku: strOrNull(v.sku),
          title: arr(p.variants).length > 1 ? `${String(p.title)} · ${String(v.title)}` : String(p.title),
          price: num(v.price),
          barcode: strOrNull(v.barcode),
          weightOz: num(v.grams) / 28.3495,
          imageUrl: strOrNull(rec(p.image).src),
        })),
    );
  },
  async pushInventory(ctx, items) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    const loc = arr((await api(domain, token, 'locations.json')).locations).map(rec)[0];
    if (!loc) throw new ChannelApiError('The store has no locations to sync inventory to', 422);
    const out: { sellerSku: string; ok: boolean; error?: string }[] = [];
    for (const i of items) {
      const inventoryItemId = i.channelProductId.split(':')[1];
      if (!inventoryItemId) {
        out.push({
          sellerSku: i.sellerSku,
          ok: false,
          error: 'Listing has no inventory item id; download products again',
        });
        continue;
      }
      try {
        await api(domain, token, 'inventory_levels/set.json', {
          method: 'POST',
          body: JSON.stringify({
            location_id: loc.id,
            inventory_item_id: Number(inventoryItemId),
            available: i.qty,
          }),
        });
        out.push({ sellerSku: i.sellerSku, ok: true });
      } catch (e) {
        out.push({
          sellerSku: i.sellerSku,
          ok: false,
          error: e instanceof Error ? e.message : 'Inventory update failed',
        });
      }
    }
    return out;
  },
  async pushShipment(ctx, s) {
    const domain = shopDomain(ctx.connection.storeName);
    const token = await accessToken(domain, ctx.credentials);
    const orderId = await resolveOrderId(domain, token, s.channelOrderId);
    if (!orderId) return { ok: false, error: `Order ${s.channelOrderId} was not found on the store` };
    const fos = arr(
      (await api(domain, token, `orders/${orderId}/fulfillment_orders.json`)).fulfillment_orders,
    )
      .map(rec)
      .filter((f) => f.status === 'open' || f.status === 'in_progress');
    if (fos.length === 0) return { ok: false, error: 'Order lines are already fulfilled on the store' };
    await api(domain, token, 'fulfillments.json', {
      method: 'POST',
      body: JSON.stringify({
        fulfillment: {
          line_items_by_fulfillment_order: fos.map((f) => ({ fulfillment_order_id: f.id })),
          tracking_info: { number: s.trackingNumber, company: s.carrier },
          notify_customer: true,
        },
      }),
    });
    return { ok: true };
  },
};

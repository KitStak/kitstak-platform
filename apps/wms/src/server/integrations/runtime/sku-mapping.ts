/**
 * Store SKU to WMS product (F-64). A product listing on the store connection that is linked to a
 * WMS product is the SKU mapping: the store can sell a product under a SKU that differs from the
 * WMS SKU. Mappings are kept on Product listings and in the connection's SKU mapping tab.
 * A mapping wins over an exact SKU match; without one, the store SKU must equal a WMS SKU of the
 * connection's client.
 */
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import * as s from '@/server/db/schema';
import type { ChannelConnectionRow } from '../channel-adapter';

export interface StoreSkuMatch {
  readonly productId: string;
  readonly productSku: string;
  /** True when a mapped listing chose the product (store SKU may differ from the WMS SKU). */
  readonly mapped: boolean;
}

export async function resolveStoreSkus(
  db: AppDb,
  c: Pick<ChannelConnectionRow, 'id' | 'clientId'>,
  storeSkus: readonly string[],
): Promise<Map<string, StoreSkuMatch>> {
  const out = new Map<string, StoreSkuMatch>();
  const skus = [...new Set(storeSkus.filter(Boolean))];
  if (skus.length === 0) return out;
  const l = s.productListings;
  const p = s.products;
  const mapped = await db
    .select({ storeSku: l.sellerSku, productId: p.id, productSku: p.sku })
    .from(l)
    .innerJoin(p, eq(p.id, l.productId))
    .where(
      and(
        eq(l.channelConnectionId, c.id),
        inArray(l.sellerSku, skus),
        isNotNull(l.productId),
        eq(p.clientId, c.clientId),
      ),
    )
    // Two listings with the same store SKU: the most recently linked one wins.
    .orderBy(desc(l.linkedAt), l.id);
  for (const m of mapped)
    if (!out.has(m.storeSku))
      out.set(m.storeSku, { productId: m.productId, productSku: m.productSku, mapped: true });
  const rest = skus.filter((sku) => !out.has(sku));
  if (rest.length === 0) return out;
  const exact = await db
    .select({ id: p.id, sku: p.sku })
    .from(p)
    .where(and(eq(p.clientId, c.clientId), inArray(p.sku, rest)))
    .orderBy(p.id);
  for (const x of exact)
    if (!out.has(x.sku)) out.set(x.sku, { productId: x.id, productSku: x.sku, mapped: false });
  return out;
}

/** "STORE-SKU to WMS-SKU" for each store SKU whose mapping points at a different WMS SKU. */
export function describeMappings(matches: ReadonlyMap<string, StoreSkuMatch>): string[] {
  return [...matches]
    .filter(([sku, m]) => m.mapped && m.productSku !== sku)
    .map(([sku, m]) => `${sku} to ${m.productSku}`)
    .sort();
}

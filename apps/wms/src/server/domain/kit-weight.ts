/**
 * Kit weight (F-52). A kit product often has no weight of its own (0 oz), so an order with a kit
 * line weighed nothing and its labels and billing used 0. A kit's weight is its own weight when
 * one is set, else the sum of its components (component weight x quantity per kit, one level
 * deep: a component that is itself a kit counts with its own weight).
 */
import { inArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import type { Tx } from './types';

interface WeighedProduct {
  readonly id: string;
  readonly isKit: boolean;
  readonly weightOz: number;
}

/** Component weight per kit for the kits in `products` that have no weight of their own. */
export async function kitComponentWeights(
  tx: Tx,
  products: Iterable<WeighedProduct>,
): Promise<Map<string, number>> {
  const kitIds = [...products].filter((p) => p.isKit && !(p.weightOz > 0)).map((p) => p.id);
  if (kitIds.length === 0) return new Map();
  const kc = schema.kitComponents;
  const p = schema.products;
  const rows = await tx
    .select({
      kitId: kc.kitProductId,
      oz: sql<number>`COALESCE(SUM(${kc.quantity} * COALESCE(${p.weightOz}, 0)), 0)`,
    })
    .from(kc)
    .innerJoin(p, sql`${p.id} = ${kc.componentProductId}`)
    .where(inArray(kc.kitProductId, kitIds))
    .groupBy(kc.kitProductId);
  return new Map(rows.map((r) => [r.kitId, Math.round(Number(r.oz) * 100) / 100]));
}

/** A product's weight for order totals: its own, else (kits) the component weight. */
export function effectiveWeightOz(p: WeighedProduct | undefined, kitOz: ReadonlyMap<string, number>): number {
  if (!p) return 0;
  if (p.weightOz > 0) return p.weightOz;
  return p.isKit ? (kitOz.get(p.id) ?? 0) : 0;
}

/** The same rule in SQL, for a products table alias: own weight, else the kit's component weight. */
export function effectiveWeightSql(product: {
  readonly id: AnyColumn;
  readonly weightOz: AnyColumn;
  readonly isKit: AnyColumn;
}): SQL<number> {
  return sql<number>`CASE WHEN COALESCE(${product.weightOz}, 0) > 0 OR NOT ${product.isKit} THEN COALESCE(${product.weightOz}, 0)
    ELSE COALESCE((SELECT SUM(kc.quantity * COALESCE(cp.weight_oz, 0)) FROM ${schema.kitComponents} kc JOIN ${schema.products} cp ON cp.id = kc.component_product_id WHERE kc.kit_product_id = ${product.id}), 0) END`;
}

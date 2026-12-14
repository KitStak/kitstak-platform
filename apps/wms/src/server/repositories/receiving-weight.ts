/**
 * Case weight at receive (F-25): the rate card weight breaks the receive drawer shows a band for,
 * and saving a weight typed at receive onto the receipt and, when it has none, the pack type.
 *
 * Reads the client's billing fees; it never changes them or how the billing engine prices them.
 * The receiving fee's "Product Weight" condition compares products.weight_oz (ounces).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import * as schema from '@/server/db/schema';
import { changeLog, type DomainCtx } from '@/server/domain';
import { dbAll } from '@/server/db/sql';
import { fromPounds, toPounds } from '@/lib/grid-defs/receiving/case-weight';

const OZ_PER_LB = 16;

/** Product Weight thresholds (pounds) on the receiving fees of the client's contracts in this warehouse. */
export async function receivingWeightBreaksLb(
  db: AppDb,
  clientId: string,
  warehouseId: string,
): Promise<{ receivingWeightBreaksLb: number[]; caseWeightBreaksLb: number[] }> {
  const rows = await dbAll<{ conditions: unknown }>(
    db,
    sql`SELECT f.conditions AS conditions FROM billing_fees f JOIN billing_contracts c ON c.id = f.contract_id
        WHERE c.client_id = ${clientId} AND c.warehouse_id = ${warehouseId} AND f.operation_type = 'Receiving'`,
  );
  const breaks = new Set<number>();
  const cases = new Set<number>();
  for (const r of rows) {
    const list = typeof r.conditions === 'string' ? (JSON.parse(r.conditions) as unknown) : r.conditions;
    if (!Array.isArray(list)) continue;
    for (const c of list as { field?: unknown; value?: unknown }[]) {
      if (c?.field === 'caseWeight') {
        for (const raw of Array.isArray(c.value) ? c.value : [c.value]) {
          const value = Number(raw);
          if (Number.isFinite(value) && value > 0) cases.add(value / OZ_PER_LB);
        }
        continue;
      }
      const oz = Number(c?.value);
      if (c?.field === 'productWeight' && Number.isFinite(oz) && oz > 0)
        breaks.add(Math.round((oz / OZ_PER_LB) * 100) / 100);
    }
  }
  return {
    receivingWeightBreaksLb: [...breaks].sort((a, b) => a - b),
    caseWeightBreaksLb: [...cases].sort((a, b) => a - b),
  };
}

/**
 * After a receipt posts: keeps the case weight on it (typed, else the pack type's), and when the
 * operator typed one and the pack type has no weight, saves it there. A pack of one unit with no
 * product weight also fills the product weight, which the receiving fee's Product Weight reads.
 */
export async function keepCaseWeight(
  tx: AppDb,
  ctx: DomainCtx,
  input: {
    readonly receiptId: string;
    readonly productId: string;
    readonly packType: string;
    readonly typedLb: number | null | undefined;
  },
): Promise<number | null> {
  const pt = schema.productPackTypes;
  const pack = (
    await tx
      .select({ id: pt.id, weight: pt.weight, weightUnit: pt.weightUnit, uomQty: pt.uomQty })
      .from(pt)
      .where(and(eq(pt.productId, input.productId), eq(pt.packType, input.packType)))
      .limit(1)
  )[0];
  const packLb = pack ? toPounds(pack.weight, pack.weightUnit) : null;
  const typed = input.typedLb && input.typedLb > 0 ? Math.round(input.typedLb * 100) / 100 : null;
  const weight = typed ?? packLb;
  if (weight === null) return null;
  await tx
    .update(schema.receipts)
    .set({ caseWeightLb: weight })
    .where(eq(schema.receipts.id, input.receiptId));
  if (!typed || !pack || packLb !== null) return weight;

  const product = (
    await tx
      .select({ sku: schema.products.sku, weightOz: schema.products.weightOz })
      .from(schema.products)
      .where(eq(schema.products.id, input.productId))
      .limit(1)
  )[0];
  await tx
    .update(pt)
    .set({ weight: fromPounds(typed, pack.weightUnit), updatedBy: ctx.userId })
    .where(eq(pt.id, pack.id));
  const fillProduct = pack.uomQty === 1 && product !== undefined && !(product.weightOz > 0);
  if (fillProduct)
    await tx
      .update(schema.products)
      .set({ weightOz: Math.round(typed * OZ_PER_LB * 100) / 100 })
      .where(eq(schema.products.id, input.productId));
  await changeLog.recordUpdate(tx, ctx, {
    entityType: 'product',
    entityId: input.productId,
    entityCode: product?.sku ?? input.packType,
    before: { [`${input.packType} weight (lb)`]: null, ...(fillProduct ? { 'Weight (lb)': null } : {}) },
    after: { [`${input.packType} weight (lb)`]: typed, ...(fillProduct ? { 'Weight (lb)': typed } : {}) },
  });
  return weight;
}

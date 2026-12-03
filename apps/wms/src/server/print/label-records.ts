/**
 * Barcode label print records -> designer records, so a saved label template (Settings >
 * Printouts & Labels) can print the same records the built-in label takes. The record is
 * validated by the built-in label's schema first, so both paths accept the same input.
 */
import type { z } from 'zod';
import type { PrintRecord } from '@/lib/grid-defs/admin/printouts';
import { fromZodError } from '@/server/api/errors';
import {
  locationLabelSchema,
  lpLabelSchema,
  mobileCartLabelSchema,
  productLabelSchema,
} from './templates/barcode-label';

const join = (parts: readonly (string | undefined)[], sep = ' | '): string =>
  parts.filter((p) => p && p.length > 0).join(sep);

const lines = (parts: readonly (string | undefined)[]): string[] =>
  parts.filter((p): p is string => Boolean(p && p.length > 0));

interface LabelMapping<S extends z.ZodType> {
  readonly schema: S;
  readonly toRecord: (r: z.output<S>) => PrintRecord;
}

const mapping = <S extends z.ZodType>(m: LabelMapping<S>): LabelMapping<z.ZodType> =>
  m as unknown as LabelMapping<z.ZodType>;

const MAPPINGS: ReadonlyMap<string, LabelMapping<z.ZodType>> = new Map([
  [
    'product-label',
    mapping({
      schema: productLabelSchema,
      toRecord: (r) => ({
        code: r.sku,
        lines: [],
        ...(r.clientCode ? { clientName: r.clientCode } : {}),
        details: lines([r.name, join([r.clientCode, r.packType])]),
        ...(r.lotNumber ? { lotNumber: r.lotNumber } : {}),
        ...(r.expiryDate ? { expiryDate: r.expiryDate } : {}),
        ...(r.workOrderCode ? { workOrderCode: r.workOrderCode } : {}),
        ...(r.quantity !== undefined ? { quantity: r.quantity } : {}),
      }),
    }),
  ],
  [
    'location-label',
    mapping({
      schema: locationLabelSchema,
      toRecord: (r) => ({
        code: r.code,
        lines: [],
        details: lines([
          join([
            r.warehouseCode,
            r.zone && `Zone ${r.zone}`,
            r.aisle && `Aisle ${r.aisle}`,
            r.level && `Level ${r.level}`,
          ]),
          r.locationType,
        ]),
        ...(r.warehouseCode ? { shipFrom: [r.warehouseCode] } : {}),
      }),
    }),
  ],
  [
    'lp-label',
    mapping({
      schema: lpLabelSchema,
      toRecord: (r) => ({
        code: r.number,
        lines: [],
        ...(r.clientName ? { clientName: r.clientName } : {}),
        details: lines([r.lpType, join([r.warehouseCode, r.locationCode]), r.clientName]),
      }),
    }),
  ],
  [
    'mobile-cart-label',
    mapping({
      schema: mobileCartLabelSchema,
      toRecord: (r) => ({ code: r.code, lines: [], details: lines([r.name, r.cartType]) }),
    }),
  ],
]);

/**
 * Designer records for a barcode label type, or null when the type has no mapping (documents
 * print from orders, not from these records). Throws VALIDATION for an invalid record.
 */
export function labelDocRecords(typeKey: string, records: readonly unknown[]): PrintRecord[] | null {
  const m = MAPPINGS.get(typeKey);
  if (!m) return null;
  return records.map((record, index) => {
    const parsed = m.schema.safeParse(record);
    if (!parsed.success) throw fromZodError(parsed.error, `Record ${index + 1} is invalid`);
    return m.toRecord(parsed.data);
  });
}

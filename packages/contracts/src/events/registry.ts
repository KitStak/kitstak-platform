import { z } from 'zod';
import { billSent } from './warehouse-bill-sent.v1';
export const changes = [
  'approved',
  'moved_to_draft',
  'recalculated',
  'renumbered',
  'canceled',
  'deleted',
  'exported',
] as const;
export type BillChangeKind = (typeof changes)[number];
function changed<T extends BillChangeKind>(change: T) {
  const id = z.string().trim().min(1).max(200);
  return {
    source: 'wms',
    consumers: ['ledger'],
    schema: z
      .object({
        ...billSent.shape,
        type: z.literal(`warehouse_bill.${change}.v1` as const),
        payload: z.object({ billId: id, billNumber: id, change: z.literal(change) }),
      })
      .refine((e) => e.payload.billId === e.entityId),
  } as const;
}
export const registry = {
  'warehouse_bill.sent.v1': { source: 'wms', consumers: ['ledger'], schema: billSent },
  'warehouse_bill.approved.v1': changed('approved'),
  'warehouse_bill.moved_to_draft.v1': changed('moved_to_draft'),
  'warehouse_bill.recalculated.v1': changed('recalculated'),
  'warehouse_bill.renumbered.v1': changed('renumbered'),
  'warehouse_bill.canceled.v1': changed('canceled'),
  'warehouse_bill.deleted.v1': changed('deleted'),
  'warehouse_bill.exported.v1': changed('exported'),
} as const;
export type WarehouseEvent = z.infer<(typeof registry)[keyof typeof registry]['schema']>;

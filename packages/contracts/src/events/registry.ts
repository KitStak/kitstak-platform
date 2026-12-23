import { workOrderReleased } from './work-order-released.v1';
export * from './work-order-released.v1';
import { productionCompleted } from './production-completed.v1';
export * from './production-completed.v1';
import { inventoryReceived } from './inventory-received.v1';
export * from './inventory-received.v1';
import { shipmentConfirmed } from './shipment-confirmed.v1';
export * from './shipment-confirmed.v1';
import { timeEntryApproved } from './time-entry-approved.v1';
export * from './time-entry-approved.v1';
import { invoicePaid } from './invoice-paid.v1';
export * from './invoice-paid.v1';
import { dealWon } from './deal-won.v1';
export * from './deal-won.v1';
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

// Contracts for the brief's workflow events. A contract alone delivers nothing: `workflowRoutes`
// below lists the destinations that are live. Never feed these to the bill dispatcher.
export const workflowContracts = {
  'work_order.released.v1': {
    source: 'wms',
    consumers: ['projects', 'crew', 'pulse'],
    schema: workOrderReleased,
  },
  'production.completed.v1': {
    source: 'projects',
    consumers: ['ledger', 'pulse'],
    schema: productionCompleted,
  },
  'inventory.received.v1': {
    source: 'wms',
    consumers: ['projects', 'ledger', 'pulse'],
    schema: inventoryReceived,
  },
  'shipment.confirmed.v1': {
    source: 'wms',
    consumers: ['crm', 'ledger', 'pulse'],
    schema: shipmentConfirmed,
  },
  'time_entry.approved.v1': {
    source: 'crew',
    consumers: ['pulse', 'projects', 'ledger'],
    schema: timeEntryApproved,
  },
  'invoice.paid.v1': { source: 'ledger', consumers: ['crm', 'projects', 'pulse'], schema: invoicePaid },
  'deal.won.v1': { source: 'crm', consumers: ['projects', 'wms'], schema: dealWon },
} as const;

type WorkflowKind = keyof typeof workflowContracts;
/** Live routes (INTEGRATION_MATRIX section 9). A destination is listed only once its handler has a
 * stored, idempotent effect that the previous pull also converges on. A kind with no entry cannot
 * be published; a listed destination must be one of the contract's consumers. */
export const workflowRoutes: {
  readonly [K in WorkflowKind]?: readonly (typeof workflowContracts)[K]['consumers'][number][];
} = {
  'work_order.released.v1': ['crew', 'pulse'],
  'production.completed.v1': ['pulse'],
  'inventory.received.v1': ['projects'],
  'shipment.confirmed.v1': ['pulse'],
  'time_entry.approved.v1': ['pulse'],
  'invoice.paid.v1': ['pulse'],
};

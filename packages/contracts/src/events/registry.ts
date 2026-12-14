import { billSent } from './warehouse-bill-sent.v1';
export const registry = {
  'warehouse_bill.sent.v1': { source: 'wms', consumers: ['ledger'], schema: billSent },
} as const;

/**
 * #12: once Build kits closed, a completed WO had no way to print a kit label. The WO More menu
 * and its Receipts tab now print one from the Kitting receipt, with LOT / WO / QTY from the build.
 */
import { describe, expect, it } from 'vitest';
import {
  kitLabelReason,
  kitReceiptLabelRecords,
  NO_KIT_RECEIPT_REASON,
} from '@/lib/grid-defs/work-orders/kit-steps';

const kit = { sku: 'DW-CASE-12', barcode: '0850012345678', name: 'DUDE Wipes case', packType: 'Case' };
const kitting = {
  type: 'Kitting',
  quantity: 40,
  lotNumber: 'L1435',
  expiryDate: '2028-01-31',
  cancelledAt: null,
};

describe('#12 kit label reprint', () => {
  it('fills lot, work order and quantity from each live Kitting receipt', () => {
    const records = kitReceiptLabelRecords(kit, 'WO1437', [
      kitting,
      { ...kitting, quantity: 10, lotNumber: 'L1436', expiryDate: null },
      { ...kitting, cancelledAt: '2026-12-09T10:00:00Z' },
      { ...kitting, type: 'DisassembleKit' },
    ]);
    expect(records).toEqual([
      expect.objectContaining({
        sku: 'DW-CASE-12',
        lotNumber: 'L1435',
        workOrderCode: 'WO1437',
        quantity: 40,
        expiryDate: '2028-01-31',
      }),
      expect.objectContaining({ lotNumber: 'L1436', workOrderCode: 'WO1437', quantity: 10 }),
    ]);
    expect(records[1]).not.toHaveProperty('expiryDate');
  });

  it('is off, with a reason, until a build posted a Kitting receipt', () => {
    expect(kitLabelReason([])).toBe(NO_KIT_RECEIPT_REASON);
    expect(kitLabelReason([{ ...kitting, cancelledAt: '2026-12-09T10:00:00Z' }])).toBe(NO_KIT_RECEIPT_REASON);
    expect(kitLabelReason([kitting])).toBeNull();
  });
});

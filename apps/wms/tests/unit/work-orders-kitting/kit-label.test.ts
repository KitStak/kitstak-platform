/**
 * Bug #9: the Product Label could not print the lot, work order or quantity of a kit build.
 * Build kits step 2 captures a lot (and expiry), but the kit barcode print sent only SKU / name /
 * pack type, the default label had no expiry / WO / qty lines, and the designer's Data field list
 * offered shipping-order fields (ship-to, carrier, store order #) instead of lot / WO / qty.
 */
import { describe, expect, it } from 'vitest';
import {
  kitBuildSummary,
  kitLabelRecord,
  kitSummaryLabelRecord,
} from '@/lib/grid-defs/work-orders/kit-steps';
import { bindableFieldsFor, printFieldValue } from '@/lib/grid-defs/admin/printouts';
import { productLabelSchema, toProductSpec } from '@/server/print/templates/barcode-label';
import { builtInSample } from '@/server/repositories/printouts-render';

const kit = { sku: 'ZTEST-KIT', barcode: '', name: 'Test kit', packType: 'Each' };

describe('Build kits: kit barcode label record', () => {
  it('carries the lot, expiry, work order and quantity just captured', () => {
    const record = kitLabelRecord({
      kit,
      workOrderCode: 'WO-1042',
      qty: 12,
      lotNumber: ' ZTEST-LOT1 ',
      expiryDate: '2027-06-30',
    });
    expect(productLabelSchema.parse(record)).toEqual({
      sku: 'ZTEST-KIT',
      barcode: 'ZTEST-KIT',
      name: 'Test kit',
      packType: 'Each',
      lotNumber: 'ZTEST-LOT1',
      expiryDate: '2027-06-30',
      workOrderCode: 'WO-1042',
      quantity: 12,
    });
  });

  it('prints the post-build summary label from the build snapshot, not the live form', () => {
    // Build with expiry A; the dialog then refetches and may reseed the form's expiry to B.
    let formExpiry: string | null = '2027-06-30';
    let formLot = ' ZTEST-LOT1 ';
    const summary = kitBuildSummary({
      qty: 12,
      status: 'Completed',
      processedQty: 12,
      location: 'A-01',
      lot: formLot,
      expiryDate: formExpiry,
      workOrderCode: 'WO-1042',
    });
    formExpiry = '2028-01-15';
    formLot = 'ZTEST-LOT2';

    const record = productLabelSchema.parse(kitSummaryLabelRecord(kit, summary));
    expect(record.expiryDate).toBe('2027-06-30');
    expect(record.lotNumber).toBe('ZTEST-LOT1');
    expect(record.workOrderCode).toBe('WO-1042');
    expect(record.quantity).toBe(12);
    expect(formExpiry).not.toBe(record.expiryDate);
    expect(formLot).not.toBe(record.lotNumber);
    expect(Object.isFrozen(summary)).toBe(true);
  });

  it('leaves out a blank lot and a missing expiry', () => {
    const record = productLabelSchema.parse(
      kitLabelRecord({ kit, workOrderCode: 'WO-1042', qty: 1, lotNumber: '  ', expiryDate: null }),
    );
    expect(record.lotNumber).toBeUndefined();
    expect(record.expiryDate).toBeUndefined();
  });
});

describe('Default Product Label', () => {
  it('prints the lot, expiry, work order and quantity when present', () => {
    const spec = toProductSpec(
      productLabelSchema.parse({
        sku: 'ZTEST-KIT',
        barcode: 'ZTEST-KIT',
        name: 'Test kit',
        packType: 'Each',
        lotNumber: 'ZTEST-LOT1',
        expiryDate: '2027-06-30',
        workOrderCode: 'WO-1042',
        quantity: 12,
      }),
    );
    const text = spec.details.join('\n');
    expect(text).toContain('Lot ZTEST-LOT1');
    expect(text).toContain('Exp 6/30/2027');
    expect(text).toContain('WO WO-1042');
    expect(text).toContain('Qty 12');
  });

  it('is unchanged for a plain product label', () => {
    const spec = toProductSpec(
      productLabelSchema.parse({ sku: 'A-1', barcode: '0123', name: 'Thing', packType: 'Each' }),
    );
    expect(spec.details).toEqual(['Each']);
  });
});

describe('Product Label designer data fields', () => {
  const keys = bindableFieldsFor('product-label').map((f) => f.key);

  it('offers lot, expiry, work order and quantity', () => {
    expect(keys).toEqual(expect.arrayContaining(['lotNumber', 'expiryDate', 'workOrderCode', 'quantity']));
  });

  it('keeps shipping-order fields off product labels', () => {
    for (const k of ['customerName', 'shipToAddress', 'carrier', 'reference', 'shipFrom'])
      expect(keys).not.toContain(k);
  });

  it('keeps the order fields for order printouts', () => {
    const order = bindableFieldsFor('packing-slip').map((f) => f.key);
    expect(order).toEqual(expect.arrayContaining(['customerName', 'shipToAddress', 'carrier']));
    expect(order).not.toContain('lotNumber');
  });

  it('resolves the new fields on a label record', () => {
    const rec = {
      code: 'ZTEST-KIT',
      lines: [],
      lotNumber: 'ZTEST-LOT1',
      expiryDate: '2027-06-30',
      workOrderCode: 'WO-1042',
      quantity: 12,
    };
    const opts = { companyName: 'KitStak' };
    expect(printFieldValue(rec, 'lotNumber', opts)).toBe('ZTEST-LOT1');
    expect(printFieldValue(rec, 'expiryDate', opts)).toBe('6/30/2027');
    expect(printFieldValue(rec, 'workOrderCode', opts)).toBe('WO-1042');
    expect(printFieldValue(rec, 'quantity', opts)).toBe('12');
    expect(printFieldValue({ code: 'X', lines: [] }, 'quantity', opts)).toBe('');
  });

  it('previews them on the built-in product label sample', () => {
    const sample = builtInSample('product-label');
    expect(printFieldValue(sample, 'lotNumber', { companyName: 'KitStak' })).not.toBe('');
  });
});

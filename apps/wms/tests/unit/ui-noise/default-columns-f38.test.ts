/**
 * F-38: Products, Work orders and Return orders start with the columns read every day. Rare
 * columns stay in the column chooser, and a viewer's saved column choice is kept as it is.
 */
import { describe, expect, it } from 'vitest';
import type { ColumnDef } from '@tanstack/react-table';
import { reconcileGridPrefs, type PrefColumn } from '@/components/grid/grid-prefs';
import { buildProductColumns } from '@/components/products/product-columns';
import { buildWoColumns } from '@/components/work-orders/wo-columns';
import { buildReturnColumns } from '@/components/returns/return-columns';
import { rulesSummary } from '@/components/returns/return-rules-card';
import { hasMoreOptionValues } from '@/components/products/wizard/step-general';
import { DEFAULT_RETURN_RULES } from '@/lib/grid-defs/admin/return-rules';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyCol = ColumnDef<any, unknown>;

const ids = (cols: readonly AnyCol[]) => cols.map((c) => c.id as string);
const shown = (cols: readonly AnyCol[]) =>
  cols.filter((c) => c.meta?.defaultVisible !== false || c.meta?.alwaysVisible).map((c) => c.id as string);
const prefCols = (cols: readonly AnyCol[]): PrefColumn[] =>
  cols.map((c) => ({
    id: c.id as string,
    defaultVisible: c.meta?.defaultVisible !== false,
    alwaysVisible: Boolean(c.meta?.alwaysVisible),
  }));

describe('products default columns', () => {
  const cols = buildProductColumns();

  it('shows the everyday columns only', () => {
    expect(shown(cols)).toEqual([
      'image',
      'clientName',
      'sku',
      'barcode',
      'name',
      'status',
      'uom',
      'createdAt',
      'onHand',
      'available',
    ]);
  });

  it('keeps every flag and rare field in the column chooser', () => {
    for (const id of [
      'isFragile',
      'isOversized',
      'isDigital',
      'isPoster',
      'isFoldable',
      'trackLot',
      'trackExpiry',
      'trackProductionDate',
      'purchasePrice',
      'productGroup',
      'description',
      'taxRate',
      'fnsku',
      'salesPrice',
      'productType',
    ]) {
      expect(ids(cols)).toContain(id);
      expect(shown(cols)).not.toContain(id);
    }
    expect(cols).toHaveLength(33);
  });

  it('keeps a saved column choice exactly as saved', () => {
    const saved = { visible: ['sku', 'fnsku', 'isFragile'], order: ids(cols) };
    const prefs = reconcileGridPrefs(saved, prefCols(cols));
    expect(prefs.visible).toEqual(['sku', 'isFragile', 'fnsku']);
  });
});

describe('work order default columns', () => {
  it('shows the everyday columns only and keeps the rest in the chooser', () => {
    const cols = buildWoColumns();
    expect(shown(cols)).toEqual([
      'code',
      'jobCode',
      'clientName',
      'status',
      'age',
      'type',
      'kitSku',
      'requestedQty',
      'createdAt',
      'plannedFinishAt',
    ]);
    expect(cols).toHaveLength(20);
  });
});

describe('return order default columns', () => {
  it('shows the everyday columns only and keeps the rest in the chooser', () => {
    const cols = buildReturnColumns();
    expect(shown(cols)).toEqual([
      'shipmentOrderCode',
      'rmaCode',
      'status',
      'sku',
      'storeOrderNumber',
      'store',
      'requestedQty',
      'returnedQty',
      'customerName',
      'trackingNumber',
      'createdAt',
      'clientName',
    ]);
    expect(ids(cols)).toContain('companyName');
    expect(cols).toHaveLength(30);
  });
});

describe('return rules card', () => {
  it('sums up the eight switches in one line', () => {
    expect(rulesSummary(DEFAULT_RETURN_RULES)).toBe('8 of 8 rules on');
    expect(rulesSummary({ ...DEFAULT_RETURN_RULES, packTypeMatch: false })).toBe('7 of 8 rules on');
  });
});

describe('product wizard more options', () => {
  const defaults = { currency: 'USD', taxRate: null, fnsku: '', isDigital: false };

  it('stays closed for the defaults', () => {
    expect(hasMoreOptionValues(defaults)).toBe(false);
    expect(hasMoreOptionValues({ ...defaults, taxRate: 0, fnsku: '  ' })).toBe(false);
  });

  it('opens when a value is set', () => {
    expect(hasMoreOptionValues({ ...defaults, currency: 'EUR' })).toBe(true);
    expect(hasMoreOptionValues({ ...defaults, taxRate: 8.25 })).toBe(true);
    expect(hasMoreOptionValues({ ...defaults, fnsku: 'X00ABC' })).toBe(true);
    expect(hasMoreOptionValues({ ...defaults, isDigital: true })).toBe(true);
  });
});

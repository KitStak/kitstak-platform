/**
 * Order import template vs the import: the template listed every Ship To column as optional, but
 * a new order's first row needs a name (or company), address 1, city and postal code.
 */
import { describe, expect, it } from 'vitest';
import { SHIPMENT_ORDER_COLUMNS, SHIPMENT_ORDER_UPDATE_COLUMNS } from '@/server/imports/columns/operations';

const byKey = (cols: typeof SHIPMENT_ORDER_COLUMNS, key: string) => cols.find((c) => c.key === key);

describe('shipment order import template (Ship To)', () => {
  it("says which Ship To columns an order's first row needs", () => {
    expect(byKey(SHIPMENT_ORDER_COLUMNS, 'shipToName')?.description).toMatch(/unless Ship To Company/);
    expect(byKey(SHIPMENT_ORDER_COLUMNS, 'shipToCompany')?.description).toMatch(/Ship To Name is blank/);
    for (const key of ['shipToAddress1', 'shipToCity', 'shipToPostalCode'])
      expect(byKey(SHIPMENT_ORDER_COLUMNS, key)?.description).toMatch(/first row/);
  });

  it('keeps them optional so later rows of the same order can leave them blank', () => {
    for (const key of ['shipToName', 'shipToCompany', 'shipToAddress1', 'shipToCity', 'shipToPostalCode'])
      expect(byKey(SHIPMENT_ORDER_COLUMNS, key)?.required).toBeFalsy();
  });

  it('keeps the country note and leaves the update template alone', () => {
    expect(byKey(SHIPMENT_ORDER_COLUMNS, 'shipToCountry')?.description).toBe('ISO 3166-1 alpha-2');
    expect(byKey(SHIPMENT_ORDER_UPDATE_COLUMNS, 'shipToName')?.description).toBeUndefined();
  });

  it('has an Order Type column so B2B orders do not land as D2C', () => {
    expect(byKey(SHIPMENT_ORDER_COLUMNS, 'orderType')?.description).toMatch(/B2B, D2C/);
  });
});

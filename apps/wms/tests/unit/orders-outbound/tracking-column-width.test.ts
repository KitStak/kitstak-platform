/**
 * F-60: the Shipped and canceled list cut 1ZKS15620323632438 to 1ZKS156203236324 with an ellipsis.
 * The tracking column must fit the longest tracking number the carriers issue (22 digit USPS IMpb),
 * the same width as Carrier shipment details.
 */
import { describe, expect, it } from 'vitest';
import { TRACKING_COLUMN_WIDTH } from '@/components/grid/cells';
import { buildOrderColumns } from '@/components/orders/orders-columns';
import { SHIPMENT_COLUMN_SPECS } from '@/components/shipping/shipments-columns';

/** About 8 px a glyph for 13 px Inter capitals and digits, plus 24 px cell padding. */
const fitsChars = (chars: number): number => chars * 8 + 24;

describe('tracking number column width (F-60)', () => {
  it('fits an 18 character UPS and a 22 digit USPS tracking number', () => {
    expect(TRACKING_COLUMN_WIDTH).toBeGreaterThanOrEqual(fitsChars('1ZKS15620323632438'.length));
    expect(TRACKING_COLUMN_WIDTH).toBeGreaterThanOrEqual(fitsChars('9400111899223344556677'.length));
  });

  it('is used by both order lists and by Carrier shipment details', () => {
    for (const view of ['backlog', 'shipped'] as const) {
      const col = buildOrderColumns(view).find((c) => c.id === 'trackingNumber');
      expect(col?.size, view).toBe(TRACKING_COLUMN_WIDTH);
    }
    expect(SHIPMENT_COLUMN_SPECS.find((c) => c.id === 'trackingNumber')?.width).toBe(TRACKING_COLUMN_WIDTH);
  });
});

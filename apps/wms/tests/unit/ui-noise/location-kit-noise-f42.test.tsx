// @vitest-environment jsdom
/**
 * F-42 (location and kit screens): unused optional location fields start collapsed, and a
 * pack type nobody measured reads "Not set" instead of "0.00 × 0.00 × 0.00".
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FormSection } from '@/components/ui/form';
import { dimensionsText } from '@/components/products/product-set-values';
import { LOCATION_INFO_DEFAULTS, locationSectionInUse } from '@/lib/grid-defs/facility/locations';

afterEach(cleanup);

const base = { ...LOCATION_INFO_DEFAULTS, code: 'A-01-02', warehouseId: 'w1' };

describe('location form optional sections', () => {
  it('stay closed for a new location with defaults', () => {
    expect(locationSectionInUse('capacity', base)).toBe(false);
    expect(locationSectionInUse('dimensions', base)).toBe(false);
    expect(locationSectionInUse('other', base)).toBe(false);
  });

  it('ignore a barcode equal to the code and units on their own', () => {
    expect(locationSectionInUse('other', { ...base, barcode: 'a-01-02' })).toBe(false);
    expect(locationSectionInUse('dimensions', { ...base, dimensionUnit: 'Centimeter' as never })).toBe(false);
  });

  it('open when a value is set', () => {
    expect(locationSectionInUse('capacity', { ...base, capacityType: 'Maximum Unit Quantity' })).toBe(true);
    expect(locationSectionInUse('capacity', { ...base, maxSkuQty: 3 })).toBe(true);
    expect(locationSectionInUse('dimensions', { ...base, aisle: '04' })).toBe(true);
    expect(locationSectionInUse('dimensions', { ...base, height: 12 })).toBe(true);
    expect(locationSectionInUse('other', { ...base, barcode: 'LOC-9' })).toBe(true);
    expect(locationSectionInUse('other', { ...base, abcCode: 'A' })).toBe(true);
    expect(locationSectionInUse('other', { ...base, printApplyOnPacking: true })).toBe(true);
  });

  it('a collapsed section shows its fields while forced open by an error', () => {
    const { rerender } = render(
      <FormSection title="Dimensions" collapsible defaultOpen={false}>
        <span>Aisle field</span>
      </FormSection>,
    );
    expect(screen.getByText('Aisle field').closest('[hidden]')).not.toBeNull();
    rerender(
      <FormSection title="Dimensions" collapsible defaultOpen={false} forceOpen>
        <span>Aisle field</span>
      </FormSection>,
    );
    expect(screen.getByText('Aisle field').closest('[hidden]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Dimensions' }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('pack type dimensions', () => {
  it('read as unset while every side is 0', () => {
    expect(dimensionsText(0, 0, 0, 'Inch')).toBeNull();
    expect(dimensionsText(null, undefined, 0, 'Inch')).toBeNull();
  });

  it('show the measured sides', () => {
    expect(dimensionsText(10, 8, 4, 'Inch')).toBe('10.00 × 8.00 × 4.00 inch');
    expect(dimensionsText(10, 0, 0, 'Centimeter')).toBe('10.00 × 0.00 × 0.00 centimeter');
  });
});

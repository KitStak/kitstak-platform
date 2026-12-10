/**
 * F-42 retest: the location detail page kept Mezzanine, ABC code and Print & apply on packing in
 * Attributes. They now sit under a closed "More attributes", and only when someone set them.
 */
import { describe, expect, it } from 'vitest';
import { rareLocationAttributes } from '@/lib/grid-defs/facility/locations';

const blank = {
  mezzanine: null,
  displayMember: null,
  abcCode: 'None',
  colorCode: null,
  printApplyOnPacking: false,
};

describe('rare location attributes (F-42)', () => {
  it('lists nothing for a location with the defaults', () => {
    expect(rareLocationAttributes(blank)).toEqual([]);
    expect(rareLocationAttributes({ ...blank, mezzanine: '  ', abcCode: '' })).toEqual([]);
  });

  it('lists only the ones someone set', () => {
    expect(
      rareLocationAttributes({ ...blank, mezzanine: 'M2', abcCode: 'A', printApplyOnPacking: true }),
    ).toEqual([
      { key: 'mezz', label: 'Mezzanine', value: 'M2' },
      { key: 'abc', label: 'ABC code', value: 'A' },
      { key: 'pap', label: 'Print & apply on packing', value: 'Yes' },
    ]);
  });

  it('leaves out a cell display member that is just the code', () => {
    expect(rareLocationAttributes({ ...blank, code: 'A-01-01-1', displayMember: 'A-01-01-1' })).toEqual([]);
    expect(rareLocationAttributes({ ...blank, code: 'A-01-01-1', displayMember: 'Bay 1' })).toEqual([
      { key: 'display', label: 'Cell display member', value: 'Bay 1' },
    ]);
  });
});

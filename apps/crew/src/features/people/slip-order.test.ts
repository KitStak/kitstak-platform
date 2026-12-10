import { describe, expect, it } from 'vitest';
import { slipOrder } from './slip-order';

const slip = (number: string, name: string) => ({
  personId: number,
  number,
  name,
  siteName: null,
  pin: '0000',
});

describe('slipOrder', () => {
  it('counts numbers the way people do', () => {
    const out = slipOrder([
      slip('T-1010', 'Temp10'),
      slip('T-1002', 'Temp2'),
      slip('T-1001', 'Temp1'),
      slip('T-1011', 'Temp11'),
    ]);
    expect(out.map((entry) => entry.number)).toEqual(['T-1001', 'T-1002', 'T-1010', 'T-1011']);
  });
  it('orders Temp2 before Temp10 when the numbers carry the name', () => {
    expect(slipOrder([slip('Temp10', 'a'), slip('Temp2', 'b')]).map((entry) => entry.number)).toEqual([
      'Temp2',
      'Temp10',
    ]);
  });
});

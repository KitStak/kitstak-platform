import { describe, expect, it } from 'vitest';
import { discountFromRef, discountLines, discountProblem, discountRef, discountWords } from './discount';

const B = (n: number) => BigInt(n);

describe('invoice discount', () => {
  it('takes a percent off each tax group, rounded once per group', () => {
    const lines = discountLines(
      [
        { amountCents: B(10_000), taxRateId: 'tx' },
        { amountCents: B(5_005), taxRateId: null },
        { amountCents: B(2_000), taxRateId: 'tx' },
      ],
      { kind: 'percent', value: '10' },
    );
    expect(lines).toEqual([
      {
        taxRateId: 'tx',
        amountCents: B(-1_200),
        quantity: '-1',
        unitPrice: '12.00',
        sourceRef: 'discount:percent:10',
      },
      {
        taxRateId: null,
        amountCents: B(-501),
        quantity: '-1',
        unitPrice: '5.01',
        sourceRef: 'discount:percent:10',
      },
    ]);
  });

  it('shares an amount by each group, and the lines add up to the amount to the cent', () => {
    const lines = discountLines(
      [
        { amountCents: B(3_333), taxRateId: 'a' },
        { amountCents: B(3_333), taxRateId: 'b' },
        { amountCents: B(3_334), taxRateId: null },
      ],
      { kind: 'amount', value: '10' },
    );
    expect(lines.reduce((sum, line) => sum + line.amountCents, B(0))).toBe(B(-1_000));
    expect(lines.map((line) => line.sourceRef)).toEqual([
      'discount:amount:10.00',
      'discount:amount:10.00',
      'discount:amount:10.00',
    ]);
  });

  it('refuses a discount above the subtotal, at zero, or above 100%', () => {
    expect(discountProblem({ kind: 'amount', value: '200' }, B(10_000))).toBe(
      'The discount is more than the subtotal.',
    );
    expect(discountProblem({ kind: 'percent', value: '0' }, B(10_000))).toBe('A discount is more than 0%.');
    expect(discountProblem({ kind: 'percent', value: '120' }, B(10_000))).toBe('A discount is 100% at most.');
    expect(discountProblem({ kind: 'percent', value: 'ten' }, B(10_000))).toBe(
      'Type the percent as a number, like 10.',
    );
    expect(() =>
      discountLines([{ amountCents: B(100), taxRateId: null }], { kind: 'amount', value: '5' }),
    ).toThrow(RangeError);
  });

  it('reads a discount back from its line marker', () => {
    expect(discountFromRef(discountRef({ kind: 'amount', value: '50' }))).toEqual({
      kind: 'amount',
      value: '50.00',
    });
    expect(discountFromRef('discount:percent:2.5')).toEqual({ kind: 'percent', value: '2.5' });
    expect(discountFromRef('pulse:job:1')).toBeNull();
    expect(discountWords({ kind: 'percent', value: '2.5' })).toBe('Discount (2.5%)');
  });
});

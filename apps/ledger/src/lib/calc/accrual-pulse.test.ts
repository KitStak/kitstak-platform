import { describe, expect, it } from 'vitest';
import { accrualRowsFromPulse, monthEnd, planAccrual, reversalDate } from './accrual';

const B = (n: number) => BigInt(n);

describe('accrual rows from Pulse earned and billed', () => {
  const names = new Map([
    ['apex', 'Apex Threads'],
    ['blue', 'Blue Harbor'],
  ]);

  it('sums jobs per customer and books the Apex example: 3,500.00 on Oct 31, reversed Nov 1', () => {
    const rows = accrualRowsFromPulse(
      [
        { coreCustomerId: 'apex', earnedCents: '800000', billedCents: '500000' },
        { coreCustomerId: 'apex', earnedCents: '450000', billedCents: '400000' },
      ],
      names,
    );
    expect(rows).toEqual([
      { customerId: 'apex', label: 'Apex Threads', earnedCents: '1250000', billedCents: '900000' },
    ]);
    const plan = planAccrual(
      rows.map((row) => ({
        ...row,
        earnedCents: BigInt(row.earnedCents),
        billedCents: BigInt(row.billedCents),
      })),
    );
    expect(plan.totalCents).toBe(B(350_000));
    expect(monthEnd('2026-10')).toBe('2026-10-31');
    expect(reversalDate('2026-10')).toBe('2026-11-01');
  });

  it('puts unknown customers on one Other work row and drops rows with nothing to book', () => {
    const rows = accrualRowsFromPulse(
      [
        { coreCustomerId: null, earnedCents: '1000', billedCents: '0' },
        { coreCustomerId: 'stranger', earnedCents: '500', billedCents: '0' },
        { coreCustomerId: 'blue', earnedCents: '700', billedCents: '700' },
      ],
      names,
    );
    expect(rows).toEqual([{ customerId: null, label: 'Other work', earnedCents: '1500', billedCents: '0' }]);
  });
});

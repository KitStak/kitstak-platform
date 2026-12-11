import { describe, expect, it } from 'vitest';
import { monthChecks, runsIn } from './volume-runs';

const shares = (runs: { share: number }[]) => runs.reduce((sum, run) => sum + run.share, 0);

describe('billing runs of the volume seed', () => {
  it('keeps the three runs of a whole month', () => {
    expect(runsIn(2026, 9, '2026-08-13', '2026-11-30')).toEqual([
      { date: '2026-09-06', share: 0.4 },
      { date: '2026-09-15', share: 0.35 },
      { date: '2026-09-24', share: 0.25 },
    ]);
  });

  it('bills the whole month on the runs after the opening (the 2026-12-10 seed)', () => {
    const runs = runsIn(2026, 8, '2026-08-13', '2026-11-30');
    expect(runs.map((run) => run.date)).toEqual(['2026-08-15', '2026-08-24']);
    expect(shares(runs)).toBeCloseTo(1, 10);
  });

  it('bills once on the first day after the opening when every run day is before it', () => {
    expect(runsIn(2026, 8, '2026-08-27', '2026-11-30')).toEqual([{ date: '2026-08-27', share: 1 }]);
  });

  it('bills nothing in a month before the opening or after last month', () => {
    expect(runsIn(2026, 7, '2026-08-13', '2026-11-30')).toEqual([]);
    expect(runsIn(2026, 12, '2026-08-13', '2026-11-30')).toEqual([]);
  });

  it('leaves out a month with nothing in it, such as an opening on the last day of a month', () => {
    // 2027-01-28: the opening is 2026-09-30, so September holds only the opening balances.
    expect(runsIn(2026, 9, '2026-10-01', '2026-12-31')).toEqual([]);
    const B = (n: number) => BigInt(n);
    const rows = [
      { revenue: B(0), costs: B(0) },
      { revenue: B(100_000), costs: B(85_000) },
    ];
    expect(monthChecks(rows)).toEqual({ everyMonthProfitable: true, marginsBetween10And25: true });
    expect(monthChecks([...rows, { revenue: B(0), costs: B(5_000) }])).toEqual({
      everyMonthProfitable: false,
      marginsBetween10And25: false,
    });
  });
});

import { COMPANY_COST_CATEGORIES as LEDGER_CATEGORIES } from '@kitstak/ledger-bridge';
import { describe, expect, it } from 'vitest';
import { COMPANY_COST_CATEGORIES, isCompanyCostCategory } from './constants';
import {
  averageMonths,
  dueRuns,
  nextRunDate,
  overheadMonths,
  repeatRef,
  repeatRefMonth,
  runDateFor,
} from './overhead';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const none = new Set<string>();

describe('overhead months', () => {
  it('lists this month then the full months before it, newest first', () => {
    const months = overheadMonths('2026-03-15', 12);
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2026-03-01');
    expect(months[1]).toBe('2026-02-01');
    expect(months[12]).toBe('2025-03-01');
  });

  it('averages the 3 full months before this one', () => {
    expect(averageMonths('2026-01-31')).toEqual(['2025-12-01', '2025-11-01', '2025-10-01']);
  });
});

describe('repeat refs', () => {
  it('round trips the month', () => {
    const ref = repeatRef(ID, '2026-04-01');
    expect(ref).toBe(`repeat:${ID}:2026-04`);
    expect(repeatRefMonth(ref)).toBe('2026-04-01');
  });

  it('ignores other refs', () => {
    expect(repeatRefMonth('ledger:abc')).toBeNull();
    expect(repeatRefMonth(null)).toBeNull();
    expect(repeatRefMonth(`repeat:${ID}:2026-4`)).toBeNull();
  });
});

describe('run dates', () => {
  it('uses the day, clamped to 1 to 28', () => {
    expect(runDateFor('2026-02-01', 5)).toBe('2026-02-05');
    expect(runDateFor('2026-02-01', 31)).toBe('2026-02-28');
    expect(runDateFor('2026-02-01', 0)).toBe('2026-02-01');
  });

  it('uses the last day of the month when there is no day', () => {
    expect(runDateFor('2026-02-01', null)).toBe('2026-02-28');
    expect(runDateFor('2028-02-01', null)).toBe('2028-02-29');
    expect(runDateFor('2026-04-01', null)).toBe('2026-04-30');
  });
});

describe('due runs', () => {
  const schedule = { startsOn: '2026-01-10', endsOn: null, dayOfMonth: 1 };

  it('skips a run before the start, and never runs after today', () => {
    const { runs } = dueRuns(schedule, '2026-04-15', none, none);
    expect(runs.map((run) => run.runDate)).toEqual(['2026-02-01', '2026-03-01', '2026-04-01']);
  });

  it('does not make a month twice', () => {
    const { runs } = dueRuns(schedule, '2026-04-15', new Set(['2026-02-01', '2026-03-01']), none);
    expect(runs.map((run) => run.month)).toEqual(['2026-04-01']);
  });

  it('lists closed months without using up the limit', () => {
    const result = dueRuns(schedule, '2026-05-15', none, new Set(['2026-02-01', '2026-03-01']), 2);
    expect(result.closed).toEqual(['2026-02-01', '2026-03-01']);
    expect(result.runs.map((run) => run.month)).toEqual(['2026-04-01', '2026-05-01']);
  });

  it('stops at the end date', () => {
    const { runs } = dueRuns({ ...schedule, endsOn: '2026-03-01' }, '2026-06-15', none, none);
    expect(runs.map((run) => run.month)).toEqual(['2026-02-01', '2026-03-01']);
  });

  it('catches up at most the limit, oldest first', () => {
    const { runs } = dueRuns(
      { startsOn: '2024-01-01', endsOn: null, dayOfMonth: null },
      '2026-06-30',
      none,
      none,
      12,
    );
    expect(runs).toHaveLength(12);
    expect(runs[0]?.month).toBe('2024-01-01');
  });
});

describe('next run date', () => {
  it('is the oldest run still due', () => {
    expect(
      nextRunDate(
        { startsOn: '2026-01-01', endsOn: null, dayOfMonth: 3 },
        '2026-02-10',
        new Set(['2026-01-01']),
        none,
      ),
    ).toBe('2026-02-03');
  });

  it('is the next run after today when nothing is due', () => {
    expect(
      nextRunDate(
        { startsOn: '2026-01-01', endsOn: null, dayOfMonth: 20 },
        '2026-02-10',
        new Set(['2026-01-01']),
        none,
      ),
    ).toBe('2026-02-20');
    expect(
      nextRunDate(
        { startsOn: '2026-01-01', endsOn: null, dayOfMonth: 3 },
        '2026-02-10',
        new Set(['2026-01-01', '2026-02-01']),
        none,
      ),
    ).toBe('2026-03-03');
  });

  it('waits for a start date in the future', () => {
    expect(
      nextRunDate({ startsOn: '2026-05-15', endsOn: null, dayOfMonth: 1 }, '2026-02-10', none, none),
    ).toBe('2026-06-01');
  });

  it('is null once it has ended', () => {
    expect(
      nextRunDate(
        { startsOn: '2026-01-01', endsOn: '2026-02-05', dayOfMonth: 3 },
        '2026-02-10',
        new Set(['2026-01-01', '2026-02-01']),
        none,
      ),
    ).toBeNull();
  });
});

describe('company cost categories', () => {
  it('match the Ledger list, in the same order', () => {
    expect([...COMPANY_COST_CATEGORIES]).toEqual([...LEDGER_CATEGORIES]);
  });

  it('checks a category', () => {
    expect(isCompanyCostCategory('rent')).toBe(true);
    expect(isCompanyCostCategory('materials')).toBe(false);
    expect(isCompanyCostCategory(3)).toBe(false);
  });
});

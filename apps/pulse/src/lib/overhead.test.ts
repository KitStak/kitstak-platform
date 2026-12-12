import { COMPANY_COST_CATEGORIES as LEDGER_CATEGORIES } from '@kitstak/ledger-bridge';
import { describe, expect, it } from 'vitest';
import { COMPANY_COST_CATEGORIES, isCompanyCostCategory } from './constants';
import {
  averageMonths,
  dueRuns,
  nextHandover,
  nextRunDate,
  overheadMonths,
  pulseSchedule,
  pulseSinceOn,
  takeoverMonth,
  takeoverSkips,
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

describe('the hand over between Pulse and Ledger (F-130)', () => {
  const never = { madeBy: null, pulseSince: null } as const;

  it('writes only when the maker changes', () => {
    expect(nextHandover({ madeBy: 'ledger', pulseSince: null }, true, '2026-09-10')).toBeNull();
    expect(nextHandover({ madeBy: 'pulse', pulseSince: '2026-09-10' }, false, '2026-10-02')).toBeNull();
  });

  it('takes the repeating costs back on the day Ledger is found stopped, and keeps that day on Ledger', () => {
    expect(nextHandover({ madeBy: 'ledger', pulseSince: null }, false, '2026-09-10')).toEqual({
      madeBy: 'pulse',
      pulseSince: '2026-09-10',
    });
    expect(nextHandover({ madeBy: 'pulse', pulseSince: '2026-09-10' }, true, '2026-11-20')).toEqual({
      madeBy: 'ledger',
      pulseSince: '2026-09-10',
    });
    // A second view only time starts from its own day.
    expect(nextHandover({ madeBy: 'ledger', pulseSince: '2026-09-10' }, false, '2027-02-03')).toEqual({
      madeBy: 'pulse',
      pulseSince: '2027-02-03',
    });
  });

  it('never holds back a workspace where Ledger never made them', () => {
    expect(nextHandover(never, false, '2026-09-10')).toEqual({ madeBy: 'pulse', pulseSince: null });
    expect(nextHandover(never, true, '2026-09-10')).toEqual({ madeBy: 'ledger', pulseSince: null });
  });

  it('starts the schedule no earlier than the takeover month', () => {
    const schedule = { startsOn: '2026-06-01', endsOn: null, dayOfMonth: 1 };
    expect(pulseSchedule(schedule, null)).toBe(schedule);
    expect(pulseSchedule(schedule, '2026-05-20')).toBe(schedule);
    expect(pulseSchedule(schedule, '2026-09-10')).toEqual({ ...schedule, startsOn: '2026-09-01' });
    // A first day later in the takeover month is kept.
    const late = { ...schedule, startsOn: '2026-09-20', dayOfMonth: 28 };
    expect(pulseSchedule(late, '2026-09-10')).toBe(late);
    // No month before the takeover month; the takeover month is in, unless Ledger counted it.
    const due = dueRuns(pulseSchedule(schedule, '2026-09-10'), '2026-12-12', none, none);
    expect(due.runs.map((run) => run.runDate)).toEqual([
      '2026-09-01',
      '2026-10-01',
      '2026-11-01',
      '2026-12-01',
    ]);
  });

  it('leaves out the takeover month only when Ledger counted the same category there', () => {
    const schedule = pulseSchedule({ startsOn: '2026-06-01', endsOn: null, dayOfMonth: 28 }, '2026-09-10');
    const rent = new Set(['rent']);
    const skips = takeoverSkips(none, '2026-09-10', 'rent', rent);
    expect([...skips]).toEqual(['2026-09-01']);
    expect(dueRuns(schedule, '2026-12-12', skips, none).runs.map((run) => run.month)).toEqual([
      '2026-10-01',
      '2026-11-01',
    ]);
    expect(takeoverSkips(none, '2026-09-10', 'utilities', rent)).toBe(none);
    expect(takeoverSkips(none, null, 'rent', rent)).toBe(none);
    expect(takeoverMonth('2026-09-10')).toBe('2026-09-01');
    expect(takeoverMonth(null)).toBeNull();
  });

  it('counts the page from today while the last run still found Ledger making them', () => {
    expect(pulseSinceOn({ madeBy: 'ledger', pulseSince: '2026-01-05' }, '2026-12-12')).toBe('2026-12-12');
    expect(pulseSinceOn({ madeBy: 'pulse', pulseSince: '2026-09-10' }, '2026-12-12')).toBe('2026-09-10');
    expect(pulseSinceOn(never, '2026-12-12')).toBeNull();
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

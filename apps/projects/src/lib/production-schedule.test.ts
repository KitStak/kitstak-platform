import { describe, expect, it } from 'vitest';
import type { ProgramCalendar } from '@kitstak/programs-engine';
import {
  canBuild,
  capacityWarnings,
  carryForward,
  compareRevisions,
  evenShares,
  isLineDay,
  lineDayCapacity,
  lineDays,
  materialLimit,
  mergePlanDays,
  moveQuantity,
  nextLineDays,
  setDayQuantity,
  spreadQuantity,
  type LineConfig,
} from './production-schedule';

// 2026-12-07 is a Monday. The program has Christmas off.
const calendar: ProgramCalendar = {
  timezone: 'UTC',
  workingDays: [1, 2, 3, 4, 5],
  daysOff: ['2026-12-25'],
  extraWorkDays: ['2026-12-12'],
  activeFrom: '2026-12-01',
  activeTo: null,
  paused: [],
};
const line: LineConfig = {
  id: 'line-a',
  name: 'Line A',
  workingDays: null,
  daysOff: ['2026-12-09'],
  downRanges: [{ from: '2026-12-16', to: '2026-12-17', reason: 'Press rebuild' }],
  ratePerHour: 50,
  hoursPerDay: 8,
  downtimeMinutes: 30,
  changeoverMinutes: 45,
  variantIds: ['v1', 'v2'],
};

describe('line calendar', () => {
  it('skips weekends, holidays, line days off and down days, and opens extra work days', () => {
    expect(lineDays(line, calendar, '2026-12-07', '2026-12-18')).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-14',
      '2026-12-15',
      '2026-12-18',
    ]);
    expect(isLineDay(line, calendar, '2026-12-25')).toBe(false);
    expect(isLineDay(line, calendar, '2026-11-30')).toBe(false);
  });

  it('uses the line work days over the program ones', () => {
    const weekend = { ...line, workingDays: [6, 0], daysOff: [], downRanges: [] };
    expect(nextLineDays(weekend, calendar, '2026-12-07', 3)).toEqual([
      '2026-12-12',
      '2026-12-13',
      '2026-12-19',
    ]);
  });

  it('checks eligible variants', () => {
    expect(canBuild(line, 'v1')).toBe(true);
    expect(canBuild(line, 'v3')).toBe(false);
    expect(canBuild(line, null)).toBe(true);
    expect(canBuild({ variantIds: [] }, 'v3')).toBe(true);
  });
});

describe('capacity', () => {
  it('takes downtime and changeovers out of the day', () => {
    expect(lineDayCapacity(line)).toBe(375); // 450 minutes at 50 an hour
    expect(lineDayCapacity(line, 2)).toBe(300); // two changeovers lose 90 minutes
    expect(lineDayCapacity({ ...line, changeoverMinutes: 600 }, 1)).toBe(0);
    expect(lineDayCapacity({ ...line, ratePerHour: null })).toBeNull();
  });

  it('warns about days over capacity and work planned on closed days', () => {
    const warnings = capacityWarnings([line], calendar, [
      { lineId: 'line-a', day: '2026-12-07', qty: 200, variantId: 'v1' },
      { lineId: 'line-a', day: '2026-12-07', qty: 150, variantId: 'v2' },
      { lineId: 'line-a', day: '2026-12-08', qty: 375, variantId: 'v1' },
      { lineId: 'line-a', day: '2026-12-09', qty: 10, variantId: 'v1' },
    ]);
    expect(warnings).toEqual([
      { lineId: 'line-a', day: '2026-12-07', planned: 350, capacity: 337.5, closed: false },
      { lineId: 'line-a', day: '2026-12-09', planned: 10, capacity: 0, closed: true },
    ]);
  });
});

describe('spreading', () => {
  const days = ['2026-12-07', '2026-12-08', '2026-12-10'];

  it('fills each day to its free capacity and reports what did not fit', () => {
    const result = spreadQuantity({
      qty: 1000,
      days,
      mode: 'fill',
      capacity: () => 375,
      load: (day) => (day === '2026-12-07' ? 100 : 0),
    });
    expect(result.days).toEqual([
      { day: '2026-12-07', qty: 275 },
      { day: '2026-12-08', qty: 375 },
      { day: '2026-12-10', qty: 350 },
    ]);
    expect(result.unplaced).toBe(0);
    expect(spreadQuantity({ qty: 2000, days, mode: 'fill', capacity: () => 375 }).unplaced).toBe(875);
  });

  it('splits evenly without losing a thousandth', () => {
    expect(evenShares(1, 3)).toEqual([0.334, 0.333, 0.333]);
    const result = spreadQuantity({ qty: 100, days, mode: 'even' });
    expect(result.days.map((d) => d.qty)).toEqual([33.334, 33.333, 33.333]);
    expect(spreadQuantity({ qty: 10, days, mode: 'fill', capacity: () => null }).days).toEqual([
      { day: days[0], qty: 10 },
    ]);
  });

  it('moves, overrides and merges days', () => {
    const plan = [
      { day: '2026-12-07', qty: 100 },
      { day: '2026-12-08', qty: 50 },
    ];
    expect(moveQuantity(plan, '2026-12-07', '2026-12-08', 40)).toEqual([
      { day: '2026-12-07', qty: 60 },
      { day: '2026-12-08', qty: 90 },
    ]);
    expect(moveQuantity(plan, '2026-12-07', '2026-12-10')).toEqual([
      { day: '2026-12-08', qty: 50 },
      { day: '2026-12-10', qty: 100 },
    ]);
    expect(setDayQuantity(plan, '2026-12-08', 0)).toEqual([{ day: '2026-12-07', qty: 100 }]);
    expect(mergePlanDays(plan, [{ day: '2026-12-07', qty: 0.1 }])[0]).toEqual({
      day: '2026-12-07',
      qty: 100.1,
    });
  });
});

describe('carry forward', () => {
  it('keeps past days and moves the shortfall onto the next open days', () => {
    const result = carryForward({
      plan: [
        { day: '2026-12-07', qty: 300 },
        { day: '2026-12-08', qty: 300 },
        { day: '2026-12-10', qty: 300 },
      ],
      actual: new Map([
        ['2026-12-07', 250],
        ['2026-12-08', 320],
      ]),
      today: '2026-12-10',
      futureDays: ['2026-12-10', '2026-12-11'],
      capacity: () => 375,
    });
    expect(result.carried).toBe(30);
    expect(result.plan).toEqual([
      { day: '2026-12-07', qty: 300 },
      { day: '2026-12-08', qty: 300 },
      { day: '2026-12-10', qty: 330 },
    ]);
  });

  it('carries nothing again once the future already holds what is left', () => {
    const input = {
      plan: [
        { day: '2026-12-07', qty: 100 },
        { day: '2026-12-08', qty: 100 },
        { day: '2026-12-09', qty: 100 },
      ],
      actual: new Map([['2026-12-07', 40]]),
      today: '2026-12-08',
      futureDays: ['2026-12-08', '2026-12-09'],
      capacity: () => 500,
      open: 260,
    } as const;
    const first = carryForward(input);
    expect(first.carried).toBe(60);
    const second = carryForward({ ...input, plan: first.plan });
    expect(second.carried).toBe(0);
    expect(second.plan).toEqual(first.plan);
  });

  it('does not carry the same miss twice on a partly planned build', () => {
    const input = {
      plan: [{ day: '2026-12-07', qty: 100 }],
      actual: new Map<string, number>(),
      today: '2026-12-08',
      futureDays: ['2026-12-08', '2026-12-09'],
      capacity: () => 500,
      open: 1000,
      baseline: 0,
    } as const;
    const first = carryForward(input);
    expect(first.carried).toBe(100);
    expect(carryForward({ ...input, plan: first.plan }).carried).toBe(0);
  });

  it('spills to later days when today is full and reports what is left', () => {
    const result = carryForward({
      plan: [{ day: '2026-12-07', qty: 500 }],
      actual: new Map(),
      today: '2026-12-08',
      futureDays: ['2026-12-08'],
      capacity: () => 375,
    });
    expect(result).toMatchObject({ carried: 375, unplaced: 125 });
  });

  it('does nothing when output kept up', () => {
    const plan = [{ day: '2026-12-07', qty: 100 }];
    expect(
      carryForward({ plan, actual: new Map([['2026-12-07', 100]]), today: '2026-12-08', futureDays: [] }),
    ).toEqual({
      plan,
      carried: 0,
      unplaced: 0,
    });
  });
});

describe('materials and revisions', () => {
  it('finds the first day the parts run out', () => {
    const plan = [
      { day: '2026-12-08', qty: 200 },
      { day: '2026-12-07', qty: 200 },
    ];
    expect(materialLimit(plan, 300)).toEqual({ firstShortDay: '2026-12-08', short: 100 });
    expect(materialLimit(plan, 400)).toEqual({ firstShortDay: null, short: 0 });
    expect(materialLimit(plan, null)).toEqual({ firstShortDay: null, short: 0 });
  });

  it('lines up the original plan, the latest plan and output', () => {
    expect(
      compareRevisions(
        [{ day: '2026-12-07', qty: 100 }],
        [
          { day: '2026-12-07', qty: 80 },
          { day: '2026-12-08', qty: 20 },
        ],
        new Map([['2026-12-07', 75]]),
        ['2026-12-07', '2026-12-08'],
        '2026-12-07',
      ),
    ).toEqual([
      { day: '2026-12-07', original: 100, current: 80, actual: 75 },
      { day: '2026-12-08', original: 0, current: 20, actual: null },
    ]);
  });
});

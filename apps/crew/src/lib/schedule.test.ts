import { describe, expect, it } from 'vitest';
import {
  assignmentWarnings,
  buildSnapshot,
  changedPeople,
  needsReason,
  openSlots,
  paidMinutes,
  shiftsHash,
  shiftTimes,
  templateDates,
  type PersonShift,
} from './schedule';

const NY = 'America/New_York';

function shift(id: string, date: string, start: string, end: string, inWeek = true): PersonShift {
  const times = shiftTimes(date, start, end, NY);
  return { shiftId: id, workDate: date, unpaidBreakMinutes: 30, inWeek, ...times };
}
const active = { status: 'active', startDate: '2026-01-01', endDate: null };

describe('shift times from templates (SPEC 5.3)', () => {
  it('places First, Second and an overnight shift', () => {
    const first = shiftTimes('2026-12-01', '06:00:00', '14:30:00', NY);
    expect(first.startAt.toISOString()).toBe('2026-12-01T11:00:00.000Z');
    expect(paidMinutes(first.startAt, first.endAt, 30)).toBe(480);
    const night = shiftTimes('2026-12-01', '22:00', '06:00', NY);
    expect(night.endAt.toISOString()).toBe('2026-12-02T11:00:00.000Z');
  });

  it('lists the template days in a week', () => {
    expect(templateDates('2026-11-29', [1, 2, 3, 4, 5])).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
    ]);
    expect(templateDates('2026-11-29', [0, 6])).toEqual(['2026-11-29', '2026-12-05']);
  });

  it('counts open slots, never below zero', () => {
    expect(openSlots(5, 3)).toBe(2);
    expect(openSlots(2, 3)).toBe(0);
  });
});

describe('assignment warnings (SPEC 6.1)', () => {
  it('has none for a normal shift', () => {
    expect(
      assignmentWarnings({ target: shift('a', '2026-12-01', '06:00', '14:30'), others: [], person: active }),
    ).toEqual([]);
  });

  it('warns on an overlap, and not when shifts only touch', () => {
    const target = shift('a', '2026-12-01', '06:00', '14:30');
    expect(
      assignmentWarnings({
        target,
        others: [shift('b', '2026-12-01', '14:00', '22:00')],
        person: active,
      }).map((w) => w.kind),
    ).toEqual(['overlap']);
    expect(
      assignmentWarnings({ target, others: [shift('b', '2026-12-01', '14:30', '23:00')], person: active }),
    ).toEqual([]);
  });

  it('warns over 40 scheduled hours in the week, at the edge', () => {
    const four = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map((date, i) =>
      shift(`s${i}`, date, '06:00', '14:30'),
    );
    const fifth = shift('f', '2026-12-04', '06:00', '14:30');
    expect(assignmentWarnings({ target: fifth, others: four, person: active })).toEqual([]);
    const long = shift('f', '2026-12-04', '06:00', '15:30');
    const warnings = assignmentWarnings({ target: long, others: four, person: active });
    expect(warnings.map((w) => w.kind)).toEqual(['over_hours']);
    expect(warnings[0]!.text).toBe('Over 40 hours this week (41.00 scheduled).');
    expect(
      assignmentWarnings({
        target: long,
        others: four.map((s) => ({ ...s, inWeek: false })),
        person: active,
      }),
    ).toEqual([]);
    expect(
      assignmentWarnings({ target: long, others: four, person: active, weeklyLimitMinutes: 2700 }),
    ).toEqual([]);
  });

  it('warns for ended, on leave and not started people', () => {
    const target = shift('a', '2026-12-01', '06:00', '14:30');
    expect(
      assignmentWarnings({
        target,
        others: [],
        person: { status: 'active', startDate: null, endDate: '2026-11-30' },
      }).map((w) => w.kind),
    ).toEqual(['ended']);
    expect(
      assignmentWarnings({
        target,
        others: [],
        person: { status: 'on_leave', startDate: null, endDate: null },
      }).map((w) => w.kind),
    ).toEqual(['not_active']);
    expect(
      assignmentWarnings({
        target,
        others: [],
        person: { status: 'active', startDate: '2026-12-02', endDate: null },
      }).map((w) => w.kind),
    ).toEqual(['not_started']);
  });

  it('passes clearance warnings through, and those need a typed reason', () => {
    const target = shift('a', '2026-12-01', '06:00', '14:30');
    const warnings = assignmentWarnings({
      target,
      others: [],
      person: active,
      clearance: [{ kind: 'not_cleared', text: 'Forklift card ends Dec 1.' }],
    });
    expect(needsReason(warnings)).toBe(true);
    expect(
      needsReason([
        { kind: 'overlap', text: 'x' },
        { kind: 'over_hours', text: 'y' },
      ]),
    ).toBe(false);
  });
});

describe('publish snapshot (notices once per publish)', () => {
  const a = {
    shiftId: 's1',
    startAt: '2026-12-01T11:00:00.000Z',
    endAt: '2026-12-01T19:30:00.000Z',
    areaId: null,
  };
  const b = {
    shiftId: 's2',
    startAt: '2026-12-02T11:00:00.000Z',
    endAt: '2026-12-02T19:30:00.000Z',
    areaId: 'x',
  };

  it('hashes a person week the same in any order', () => {
    expect(shiftsHash([a, b])).toBe(shiftsHash([b, a]));
    expect(shiftsHash([a])).not.toBe(shiftsHash([a, b]));
    expect(shiftsHash([a])).toHaveLength(16);
  });

  it('tells only the people whose shifts changed, and nobody the second time', () => {
    const first = buildSnapshot(
      new Map([
        ['p1', [a]],
        ['p2', [b]],
        ['p3', []],
      ]),
    );
    expect(Object.keys(first).sort()).toEqual(['p1', 'p2']);
    expect(changedPeople({}, first)).toEqual({ changed: ['p1', 'p2'], removed: [] });
    expect(changedPeople(first, first)).toEqual({ changed: [], removed: [] });
    const next = buildSnapshot(new Map([['p1', [a, b]]]));
    expect(changedPeople(first, next)).toEqual({ changed: ['p1'], removed: ['p2'] });
  });
});

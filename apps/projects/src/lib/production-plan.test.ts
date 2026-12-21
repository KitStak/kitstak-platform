import { describe, expect, it } from 'vitest';
import {
  dayTotals,
  draftChanges,
  lineDay,
  materialShortDays,
  overPlanned,
  plansFor,
  stepAnchor,
  unplanned,
  viewRange,
  warningsFor,
  withDay,
  withMove,
  withShift,
  withSplit,
  type PlanBuildDTO,
  type PlanDraft,
  type ProductionPlanDTO,
} from './production-plan';

// 2026-12-07 is a Monday. Today is Tuesday 2026-12-08. Christmas is off.
const build = (id: string, over: Partial<PlanBuildDTO> = {}): PlanBuildDTO => ({
  id,
  key: id.toUpperCase(),
  title: id,
  workOrderRef: null,
  variantId: 'v1',
  variantName: 'Kit',
  lineId: 'line-a',
  plannedQty: 300,
  priorQty: 0,
  builtQty: 0,
  open: 300,
  buildDate: '2026-12-08',
  dueOn: null,
  held: false,
  finished: false,
  splitFromId: null,
  ...over,
});

const dto: ProductionPlanDTO = {
  key: 'KIT',
  unit: 'kits',
  today: '2026-12-08',
  canPlan: true,
  from: '2026-12-07',
  to: '2026-12-20',
  calendar: {
    timezone: 'UTC',
    workingDays: [1, 2, 3, 4, 5],
    daysOff: ['2026-12-25'],
    extraWorkDays: [],
    activeFrom: null,
    activeTo: null,
    paused: [],
  },
  holidays: [],
  lines: [
    {
      id: 'line-a',
      name: 'Line A',
      workingDays: null,
      daysOff: ['2026-12-10'],
      downRanges: [],
      ratePerHour: 25,
      hoursPerDay: 8,
      downtimeMinutes: 0,
      changeoverMinutes: 60,
      variantIds: [],
    },
  ],
  retiredLines: [],
  builds: [build('b1'), build('b2', { variantId: 'v2', open: 50, plannedQty: 50 })],
  plan: [
    { buildId: 'b1', day: '2026-12-07', qty: 100, source: 'auto', lineId: 'line-a' },
    { buildId: 'b1', day: '2026-12-08', qty: 100, source: 'auto', lineId: 'line-a' },
    { buildId: 'b1', day: '2026-12-09', qty: 100, source: 'auto', lineId: 'line-a' },
    { buildId: 'b2', day: '2026-12-09', qty: 50, source: 'manual', lineId: 'line-a' },
  ],
  original: [{ buildId: 'b1', day: '2026-12-07', qty: 150 }],
  actual: [{ buildId: 'b1', day: '2026-12-07', qty: 80 }],
  materials: [{ variantId: 'v1', name: 'Kit', buildable: 150 }],
  revision: null,
};
const none: PlanDraft = new Map();

describe('view ranges', () => {
  it('shows whole weeks around the month in the calendar', () => {
    expect(viewRange('calendar', '2026-12-08')).toEqual({ from: '2026-11-29', to: '2027-01-02' });
  });

  it('shows two weeks in the table and four in the timeline', () => {
    expect(viewRange('table', '2026-12-08')).toEqual({ from: '2026-12-08', to: '2026-12-21' });
    expect(viewRange('timeline', '2026-12-08').to).toBe('2027-01-04');
  });

  it('steps a month in the calendar and across the year end', () => {
    expect(stepAnchor('calendar', '2026-12-08', 1)).toBe('2027-01-01');
    expect(stepAnchor('calendar', '2026-01-20', -1)).toBe('2025-12-01');
    expect(stepAnchor('table', '2026-12-08', -1)).toBe('2026-11-24');
  });
});

describe('the draft', () => {
  it('keeps past days and replaces a drafted build from today on', () => {
    const draft = withDay(dto, none, 'b1', '2026-12-08', 40);
    const plans = plansFor(dto, draft);
    expect(plans.get('b1')).toEqual([
      { day: '2026-12-07', qty: 100 },
      { day: '2026-12-08', qty: 40 },
      { day: '2026-12-09', qty: 100 },
    ]);
    expect(draftChanges(draft)).toEqual([
      {
        buildId: 'b1',
        days: [
          { day: '2026-12-08', qty: 40 },
          { day: '2026-12-09', qty: 100 },
        ],
      },
    ]);
  });

  it('drops a build from the draft when it is back to the saved plan', () => {
    const changed = withDay(dto, none, 'b1', '2026-12-08', 40);
    expect(withDay(dto, changed, 'b1', '2026-12-08', 100).size).toBe(0);
  });

  it('moves part of a day and keeps the rest', () => {
    const draft = withMove(dto, none, 'b1', '2026-12-09', '2026-12-11', 30);
    expect(draft.get('b1')).toEqual([
      { day: '2026-12-08', qty: 100 },
      { day: '2026-12-09', qty: 70 },
      { day: '2026-12-11', qty: 30 },
    ]);
  });

  it('splits a day over the next days the line runs, skipping its day off', () => {
    const draft = withSplit(dto, none, 'b1', '2026-12-09', 3);
    expect(draft.get('b1')).toEqual([
      { day: '2026-12-08', qty: 100 },
      { day: '2026-12-09', qty: 33.334 },
      { day: '2026-12-11', qty: 33.333 },
      { day: '2026-12-14', qty: 33.333 },
    ]);
  });

  it('shifts a plan without pulling days before today', () => {
    const draft = withShift(dto, none, 'b1', -1);
    expect(draft.get('b1')).toEqual([{ day: '2026-12-08', qty: 200 }]);
    expect(withShift(dto, none, 'b1', 2).get('b1')).toEqual([
      { day: '2026-12-10', qty: 100 },
      { day: '2026-12-11', qty: 100 },
    ]);
  });

  it('flags a build planned past what is left', () => {
    const draft = withDay(dto, none, 'b2', '2026-12-11', 20);
    expect(unplanned(dto.builds[1]!, plansFor(dto, draft).get('b2'), dto.today)).toBe(-20);
    expect(overPlanned(dto, draft).map((b) => b.id)).toEqual(['b2']);
  });
});

describe('checks', () => {
  it('counts a changeover when two variants share a line day', () => {
    const plans = plansFor(dto, none);
    // 25 an hour for 8 hours is 200; one changeover of an hour takes 25.
    expect(lineDay(dto, plans, 'line-a', '2026-12-09')).toEqual({ planned: 150, capacity: 175, open: true });
    expect(lineDay(dto, plans, 'line-a', '2026-12-10')).toEqual({ planned: 0, capacity: 0, open: false });
  });

  it('warns when a move lands on the line day off', () => {
    const draft = withMove(dto, none, 'b1', '2026-12-09', '2026-12-10');
    const warnings = warningsFor(dto, plansFor(dto, draft));
    expect(warnings).toEqual([expect.objectContaining({ day: '2026-12-10', closed: true })]);
  });

  it('finds the first day the parts run out', () => {
    expect(materialShortDays(dto, plansFor(dto, none)).get('v1')).toBe('2026-12-09');
  });

  it('totals the first plan, the current plan and output for a day', () => {
    expect(dayTotals(dto, plansFor(dto, none), '2026-12-07')).toEqual({
      original: 150,
      current: 100,
      actual: 80,
    });
    expect(dayTotals(dto, plansFor(dto, none), '2026-12-09').actual).toBeNull();
  });
});

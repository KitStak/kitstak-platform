import { describe, expect, it } from 'vitest';
import {
  calcPlanDay,
  ceilDiv,
  explainDay,
  gapState,
  gapWords,
  hours100Text,
  pickPace,
  readDecimal,
  shiftHours100,
  shortDaysLabel,
  signalsByMonth,
  unitsText,
  type PaceRow,
} from './plan';

const day = (over: Partial<Parameters<typeof calcPlanDay>[0]> = {}) => ({
  inputs: [],
  indirectHours: null,
  indirectBp: 0,
  shiftMinutes: 480,
  peopleScheduled: 0,
  tempRateCents: null,
  ...over,
});

describe('calcPlanDay (SPEC 4.9)', () => {
  it('works the spec example: 1,200 kits at 16, 4 setup, 6 not on a job, 8 scheduled, temps at $19.50', () => {
    const result = calcPlanDay(
      day({
        inputs: [{ key: 'kits', units: '1200', pace: '16', setupHours: '4' }],
        indirectHours: '6',
        peopleScheduled: 8,
        tempRateCents: 1950,
      }),
    );
    expect(result.directByKey.kits).toBe(7500);
    expect(result.directHours100).toBe(7500);
    expect(result.setupHours100).toBe(400);
    expect(result.indirectHours100).toBe(600);
    expect(result.indirectFrom).toBe('typed');
    expect(result.hoursNeeded100).toBe(8500);
    expect(result.shiftHours100).toBe(800);
    expect(result.peopleNeeded).toBe(11);
    expect(result.gap).toBe(3);
    expect(result.tempCostCents).toBe(46800);
    expect(gapWords(result.gap)).toBe('3 people short');
    expect(explainDay(result, 8)).toBe(
      '75.00 hours of work plus 4.00 setup plus 6.00 not on a job is 85.00 hours. 85.00 divided by 8.00 hours a shift is 10.625, so 11 people. 8 scheduled: 3 people short.',
    );
  });

  it('takes the ceiling only above an exact multiple', () => {
    expect(
      calcPlanDay(day({ inputs: [{ key: 'a', units: '1280', pace: '16', setupHours: '0' }] })).peopleNeeded,
    ).toBe(10);
    expect(
      calcPlanDay(day({ inputs: [{ key: 'a', units: '1281', pace: '16', setupHours: '0' }] })).peopleNeeded,
    ).toBe(11);
    expect(ceilDiv(8000, 800)).toBe(10);
    expect(ceilDiv(8001, 800)).toBe(11);
    expect(ceilDiv(0, 800)).toBe(0);
  });

  it('lists an input with no pace and leaves it out of the total', () => {
    const result = calcPlanDay(
      day({
        inputs: [
          { key: 'kits', units: '1200', pace: '16', setupHours: '0' },
          { key: 'count', units: '3000', pace: null, setupHours: '2' },
        ],
      }),
    );
    expect(result.missingPace).toEqual(['count']);
    expect(result.directByKey.count).toBeNull();
    expect(result.directHours100).toBe(7500);
    // Setup hours of a row with no pace still count: the setup is real work whatever the pace.
    expect(result.hoursNeeded100).toBe(7700);
  });

  it('works time not on a job from the percent when the day has no typed hours', () => {
    const result = calcPlanDay(
      day({ inputs: [{ key: 'a', units: '1200', pace: '16', setupHours: '4' }], indirectBp: 800 }),
    );
    expect(result.indirectFrom).toBe('percent');
    expect(result.indirectHours100).toBe(600);
    expect(result.hoursNeeded100).toBe(8500);
  });

  it('rounds once at hours needed, half away from zero, from exact fractions', () => {
    // 100 / 3 = 33.333..., 50 / 3 = 16.666..., together exactly 50.00 (two rounded rows would give 50.00 too, 33.33 + 16.67).
    const result = calcPlanDay(
      day({
        inputs: [
          { key: 'a', units: '100', pace: '3', setupHours: '0' },
          { key: 'b', units: '50', pace: '3', setupHours: '0' },
        ],
      }),
    );
    expect(result.hoursNeeded100).toBe(5000);
    // 1 / 8 = 0.125 rounds up to 0.13.
    expect(
      calcPlanDay(day({ inputs: [{ key: 'a', units: '1', pace: '8', setupHours: '0' }] })).hoursNeeded100,
    ).toBe(13);
    // Three rows of 1 / 3: each shows 0.33, the total is 1.00 (not 0.99).
    const thirds = calcPlanDay(
      day({ inputs: ['a', 'b', 'c'].map((key) => ({ key, units: '1', pace: '3', setupHours: '0' })) }),
    );
    expect(thirds.directByKey.a).toBe(33);
    expect(thirds.hoursNeeded100).toBe(100);
  });

  it('shows people extra and no temp cost when more are scheduled than needed', () => {
    const result = calcPlanDay(
      day({
        inputs: [{ key: 'a', units: '640', pace: '16', setupHours: '0' }],
        peopleScheduled: 8,
        tempRateCents: 1950,
      }),
    );
    expect(result.peopleNeeded).toBe(5);
    expect(result.gap).toBe(-3);
    expect(result.tempCostCents).toBeNull();
    expect(gapWords(-1)).toBe('1 person extra');
    expect(gapWords(0)).toBe('Right on plan');
  });

  it('gives no people and no cost without a default shift, and no cost without a rate', () => {
    const noShift = calcPlanDay(
      day({
        inputs: [{ key: 'a', units: '1200', pace: '16', setupHours: '0' }],
        shiftMinutes: null,
        tempRateCents: 1950,
      }),
    );
    expect(noShift.peopleNeeded).toBeNull();
    expect(noShift.gap).toBeNull();
    expect(noShift.tempCostCents).toBeNull();
    expect(gapState(noShift, true)).toBe('no_shift');
    const noRate = calcPlanDay(
      day({ inputs: [{ key: 'a', units: '1200', pace: '16', setupHours: '0' }], peopleScheduled: 1 }),
    );
    expect(noRate.gap).toBe(9);
    expect(noRate.tempCostCents).toBeNull();
  });

  it('works the temp cost in cents with divRound', () => {
    // 7.5 paid hours (450 minutes) is 750; 2 short at $18.33: 2 * 750 * 1833 / 100 = 27495.
    const result = calcPlanDay(
      day({
        inputs: [{ key: 'a', units: '120', pace: '10', setupHours: '0' }],
        shiftMinutes: 450,
        tempRateCents: 1833,
      }),
    );
    expect(result.peopleNeeded).toBe(2);
    expect(result.tempCostCents).toBe(27495);
  });

  it('labels a day by its state', () => {
    expect(gapState({ gap: 3, hoursNeeded100: 1, peopleNeeded: 1 }, true)).toBe('short');
    expect(gapState({ gap: -1, hoursNeeded100: 1, peopleNeeded: 1 }, true)).toBe('extra');
    expect(gapState({ gap: 0, hoursNeeded100: 1, peopleNeeded: 1 }, true)).toBe('even');
    expect(gapState({ gap: -8, hoursNeeded100: 0, peopleNeeded: 0 }, false)).toBe('no_work');
  });
});

describe('shift hours and text', () => {
  it('turns paid minutes into hundredths of an hour', () => {
    expect(shiftHours100(480)).toBe(800);
    expect(shiftHours100(470)).toBe(783);
    expect(shiftHours100(600)).toBe(1000);
  });
  it('writes hours and units for the screen', () => {
    expect(hours100Text(8500)).toBe('85.00');
    expect(hours100Text(13)).toBe('0.13');
    expect(unitsText('1200.000')).toBe('1,200');
    expect(unitsText('12.500')).toBe('12.5');
  });
});

describe('pickPace', () => {
  const paces: PaceRow[] = [
    {
      id: 'all-old',
      siteId: null,
      activity: 'kit_build',
      unitLabel: 'kits',
      unitsPerLaborHour: '14.000',
      effectiveFrom: '2026-01-01',
    },
    {
      id: 'site-old',
      siteId: 'S1',
      activity: 'kit_build',
      unitLabel: 'kits',
      unitsPerLaborHour: '15.000',
      effectiveFrom: '2026-01-01',
    },
    {
      id: 'site-new',
      siteId: 'S1',
      activity: 'kit_build',
      unitLabel: 'kits',
      unitsPerLaborHour: '16.000',
      effectiveFrom: '2026-12-01',
    },
  ];
  it('uses the row pace first, then Pulse, then the site, then all sites', () => {
    expect(
      pickPace({ pace: '20', siteId: 'S1', activity: 'kit_build', workDate: '2026-12-08' }, paces),
    ).toMatchObject({ pace: '20', source: 'row' });
    expect(
      pickPace(
        { pace: null, pulsePace: '18', siteId: 'S1', activity: 'kit_build', workDate: '2026-12-08' },
        paces,
      ),
    ).toMatchObject({ pace: '18', source: 'pulse' });
    expect(
      pickPace({ pace: null, siteId: 'S1', activity: 'kit_build', workDate: '2026-12-08' }, paces),
    ).toMatchObject({ pace: '16.000', source: 'site', paceId: 'site-new' });
    expect(
      pickPace({ pace: null, siteId: 'S1', activity: 'kit_build', workDate: '2026-11-30' }, paces),
    ).toMatchObject({ pace: '15.000', paceId: 'site-old' });
    expect(
      pickPace({ pace: null, siteId: 'S2', activity: 'kit_build', workDate: '2026-12-08' }, paces),
    ).toMatchObject({ pace: '14.000', source: 'all_sites' });
  });
  it('finds none before any pace starts or for another activity', () => {
    expect(
      pickPace({ pace: null, siteId: 'S2', activity: 'kit_build', workDate: '2025-12-31' }, paces),
    ).toMatchObject({ pace: null, source: 'none' });
    expect(
      pickPace({ pace: null, siteId: 'S1', activity: 'receiving', workDate: '2026-12-08' }, paces).source,
    ).toBe('none');
  });
});

describe('readDecimal', () => {
  it('reads typed numbers with their places', () => {
    expect(readDecimal('1,200', { places: 3, min: 0 })).toEqual({ ok: true, value: '1200.000' });
    expect(readDecimal('16', { places: 3, above: 0 })).toEqual({ ok: true, value: '16.000' });
    expect(readDecimal('0', { places: 3, above: 0 }).ok).toBe(false);
    expect(readDecimal('4.555', { places: 2 }).ok).toBe(false);
    expect(readDecimal('abc', { places: 2 }).ok).toBe(false);
    expect(readDecimal('', { places: 2 }).ok).toBe(false);
  });
});

describe('signalsByMonth (SPEC 8.5)', () => {
  it('sums people per day by start month in a plain sentence', () => {
    const months = signalsByMonth([
      { startDate: '2027-01-04', peoplePerDay: '6' },
      { startDate: '2027-01-11', peoplePerDay: '5.5' },
      { startDate: '2027-01-20', peoplePerDay: '2.5' },
      { startDate: '2027-02-01', peoplePerDay: null },
    ]);
    expect(months[0]).toMatchObject({ month: '2027-01', count: 3, people: 14, untyped: 0 });
    expect(months[0]!.sentence).toBe(
      '3 new programs start in January and need about 14 more people per day.',
    );
    expect(months[1]!.sentence).toBe('1 new program starts in February and needs people per day typed in.');
  });
});

describe('shortDaysLabel', () => {
  it('counts days, not people', () => {
    expect(shortDaysLabel(1)).toBe('1 day short');
    expect(shortDaysLabel(2)).toBe('2 days short');
  });
});

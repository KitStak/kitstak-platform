import { describe, expect, it } from 'vitest';
import { divRoundInt, hoursText, minutesToHours100, roundPunch, secondsToMinutes } from './round';
import { zonedToUtc } from './zone';

const CHI = 'America/Chicago';
const at = (time: string, date = '2026-12-01') =>
  zonedToUtc(date, time.slice(0, 5), CHI).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0);
const local = (instant: Date) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: CHI,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(instant);

describe('time/round (SPEC 4.3, increment 15)', () => {
  it('nearest: the worked examples, a tie goes the way of the worker', () => {
    expect(local(roundPunch(new Date(at('06:53')), 'in', 'nearest', 15, CHI))).toBe('07:00:00');
    expect(local(roundPunch(new Date(at('06:52:30')), 'in', 'nearest', 15, CHI))).toBe('06:45:00');
    expect(local(roundPunch(new Date(at('15:22')), 'out', 'nearest', 15, CHI))).toBe('15:15:00');
    expect(local(roundPunch(new Date(at('15:23')), 'out', 'nearest', 15, CHI))).toBe('15:30:00');
    expect(local(roundPunch(new Date(at('15:22:30')), 'out', 'nearest', 15, CHI))).toBe('15:30:00');
  });

  it('worker_favor: in rounds down, out rounds up', () => {
    expect(local(roundPunch(new Date(at('06:58')), 'in', 'worker_favor', 15, CHI))).toBe('06:45:00');
    expect(local(roundPunch(new Date(at('15:02')), 'out', 'worker_favor', 15, CHI))).toBe('15:15:00');
  });

  it('exact: 6:58:40 to 15:02:10 is 483.5 minutes of span and divRound gives 484', () => {
    const inAt = roundPunch(new Date(at('06:58:40')), 'in', 'exact', null, CHI);
    const outAt = roundPunch(new Date(at('15:02:10')), 'out', 'exact', null, CHI);
    const seconds = (outAt.getTime() - inAt.getTime()) / 1000;
    expect(seconds / 60).toBe(483.5);
    expect(secondsToMinutes(seconds)).toBe(484);
  });

  it('each increment lands on the wall clock step, also in a half hour zone', () => {
    for (const step of [5, 6, 10, 15]) {
      const moved = roundPunch(new Date(at('07:03:20')), 'in', 'worker_favor', step, CHI);
      expect(Number(local(moved).slice(3, 5)) % step).toBe(0);
    }
    // 07:08 in Kolkata (UTC+5:30) becomes 07:00.
    const india = roundPunch(new Date('2026-12-01T01:38:00Z'), 'in', 'worker_favor', 15, 'Asia/Kolkata');
    expect(india.toISOString()).toBe('2026-12-01T01:30:00.000Z');
  });

  it('a time on the step never moves', () => {
    expect(roundPunch(new Date(at('07:00')), 'in', 'nearest', 15, CHI).getTime()).toBe(at('07:00'));
  });

  it('property: no mode moves time against the worker', () => {
    for (const step of [5, 6, 10, 15]) {
      let nearestNet = 0;
      for (let second = 0; second < step * 60; second += 7) {
        const real = at('07:00') + second * 1000;
        const inFavor = roundPunch(new Date(real), 'in', 'worker_favor', step, CHI).getTime();
        const outFavor = roundPunch(new Date(real), 'out', 'worker_favor', step, CHI).getTime();
        expect(inFavor).toBeLessThanOrEqual(real);
        expect(outFavor).toBeGreaterThanOrEqual(real);
        expect(roundPunch(new Date(real), 'in', 'exact', step, CHI).getTime()).toBe(real);
        const inNear = roundPunch(new Date(real), 'in', 'nearest', step, CHI).getTime();
        const outNear = roundPunch(new Date(real), 'out', 'nearest', step, CHI).getTime();
        expect(Math.abs(inNear - real)).toBeLessThanOrEqual((step * 60_000) / 2);
        // A worker who clocks in and out at the same point in the step never loses time overall.
        nearestNet += outNear - real - (inNear - real);
      }
      expect(nearestNet).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('hours and minutes (SPEC 4.1)', () => {
  it('rounds half away from zero', () => {
    expect(divRoundInt(29010, 60)).toBe(484);
    expect(divRoundInt(-90, 60)).toBe(-2);
    expect(minutesToHours100(510)).toBe(850);
    expect(minutesToHours100(1)).toBe(2);
    expect(hoursText(150)).toBe('2.50');
    expect(hoursText(2400)).toBe('40.00');
  });
});

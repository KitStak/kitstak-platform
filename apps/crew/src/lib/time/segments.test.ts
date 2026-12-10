import { describe, expect, it } from 'vitest';
import {
  allowedNext,
  buildSegments,
  currentRun,
  isDoubleTap,
  nextState,
  stateAfter,
  workDateForClockIn,
  type EnginePunch,
} from './segments';
import { zonedToUtc } from './zone';

const CHI = 'America/Chicago';
let n = 0;
const p = (
  kind: EnginePunch['kind'],
  time: string,
  extra: Partial<EnginePunch> = {},
  date = '2026-12-01',
): EnginePunch => ({
  id: `p${(n += 1)}`,
  kind,
  breakKind: kind === 'break_start' ? 'meal' : null,
  at: new Date(
    zonedToUtc(date, time.slice(0, 5), CHI).getTime() + (time.length > 5 ? Number(time.slice(6)) * 1000 : 0),
  ),
  areaId: 'A',
  pulseJobId: null,
  ...extra,
});
const rules = { shortBreakPaidUnderMinutes: 20 };
const minutesOf = (result: ReturnType<typeof buildSegments>, kind: string) =>
  result.segments
    .filter((segment) => segment.kind === kind)
    .reduce((sum, segment) => sum + segment.seconds, 0) / 60;

describe('time/segments (SPEC 4.2)', () => {
  it('in, meal, out: work and an unpaid meal', () => {
    const result = buildSegments(
      [p('in', '07:00'), p('break_start', '11:00'), p('break_end', '11:30'), p('out', '15:30')],
      rules,
    );
    expect(minutesOf(result, 'work')).toBe(480);
    expect(minutesOf(result, 'unpaid_break')).toBe(30);
    expect(result.problems).toEqual([]);
    expect(result.state).toBe('off');
  });

  it('a rest break is paid; a meal under 20 minutes is paid, 20 minutes is unpaid', () => {
    const rest = buildSegments(
      [
        p('in', '07:00'),
        p('break_start', '09:00', { breakKind: 'rest' }),
        p('break_end', '09:25'),
        p('out', '10:00'),
      ],
      rules,
    );
    expect(minutesOf(rest, 'paid_break')).toBe(25);
    const short = buildSegments(
      [p('in', '07:00'), p('break_start', '09:00'), p('break_end', '09:19:59'), p('out', '10:00')],
      rules,
    );
    expect(minutesOf(short, 'paid_break')).toBeCloseTo(19.983, 2);
    const twenty = buildSegments(
      [p('in', '07:00'), p('break_start', '09:00'), p('break_end', '09:20'), p('out', '10:00')],
      rules,
    );
    expect(minutesOf(twenty, 'unpaid_break')).toBe(20);
  });

  it('a switch splits work by area and job without leaving work', () => {
    const result = buildSegments(
      [p('in', '07:00'), p('switch', '09:00', { areaId: 'B', pulseJobId: 'J1' }), p('out', '10:00')],
      rules,
    );
    expect(
      result.segments.map((segment) => [segment.areaId, segment.pulseJobId, segment.seconds / 60]),
    ).toEqual([
      ['A', null, 120],
      ['B', 'J1', 60],
    ]);
  });

  it('a missing clock out is never guessed: no time after the last punch', () => {
    const result = buildSegments(
      [p('in', '07:00'), p('break_start', '11:00'), p('break_end', '11:30')],
      rules,
    );
    expect(result.problems).toContain('missing_out');
    expect(minutesOf(result, 'work')).toBe(240);
  });

  it('a missing break end is never guessed', () => {
    const result = buildSegments([p('in', '07:00'), p('break_start', '11:00'), p('out', '15:30')], rules);
    expect(result.problems).toContain('missing_break_end');
    expect(minutesOf(result, 'work')).toBe(240);
    expect(minutesOf(result, 'unpaid_break')).toBe(0);
  });

  it('out of order punches and two clock ins are flagged', () => {
    expect(buildSegments([p('out', '07:00')], rules).problems).toEqual(['sequence']);
    expect(buildSegments([p('break_end', '07:00')], rules).problems).toEqual(['sequence']);
    expect(buildSegments([p('in', '07:00'), p('in', '08:00'), p('out', '09:00')], rules).problems).toEqual([
      'overlap',
    ]);
    expect(
      buildSegments([p('in', '07:00'), p('out', '08:00', { flags: ['sequence'] })], rules).problems,
    ).toEqual(['sequence']);
  });

  it('a punch that arrived out of order stops counting once a supervisor fixed the day (SPEC 4.2, 4.6)', () => {
    const day = [p('in', '07:00'), p('out', '08:00', { flags: ['sequence'] })];
    expect(buildSegments(day, rules, new Map(), { reviewed: true }).problems).toEqual([]);
    // A real gap still shows after a fix.
    expect(
      buildSegments(
        [p('in', '07:00'), p('break_start', '11:00'), p('out', '15:00', { flags: ['sequence'] })],
        rules,
        new Map(),
        { reviewed: true },
      ).problems,
    ).toContain('missing_break_end');
  });

  it('double taps within 60 seconds count once', () => {
    const result = buildSegments(
      [p('in', '07:00'), p('in', '07:00:40'), p('out', '15:00'), p('out', '15:00:59')],
      rules,
    );
    expect(result.problems).toEqual([]);
    expect(result.kept).toHaveLength(2);
    expect(isDoubleTap({ kind: 'in', at: new Date(0) }, 'in', new Date(59_000))).toBe(true);
    expect(isDoubleTap({ kind: 'in', at: new Date(0) }, 'in', new Date(60_000))).toBe(false);
    expect(isDoubleTap({ kind: 'in', at: new Date(0) }, 'out', new Date(1_000))).toBe(false);
  });

  it('counts from rounded times without passing a neighbor punch', () => {
    const inPunch = p('in', '06:53');
    const result = buildSegments(
      [inPunch, p('break_start', '06:55'), p('break_end', '07:30'), p('out', '08:00')],
      rules,
      new Map([[inPunch.id, p('in', '07:00').at]]),
    );
    expect(result.segments[0]!.seconds).toBe(0);
  });

  it('the allowed sequence', () => {
    expect(allowedNext('off')).toEqual(['in']);
    expect(allowedNext('working')).toEqual(['break_start', 'switch', 'out']);
    expect(allowedNext('on_break')).toEqual(['break_end']);
    expect(nextState('off', 'out')).toBeNull();
    expect(stateAfter([{ kind: 'in' }, { kind: 'break_start' }])).toBe('on_break');
  });
});

describe('work date of a clock in (SPEC 4.2, the 120 minute shift match)', () => {
  const night = { workDate: '2026-12-01', startAt: zonedToUtc('2026-12-01', '22:00', CHI) };

  it('a clock in near a shift start takes the shift work date, even after midnight', () => {
    expect(workDateForClockIn(zonedToUtc('2026-12-01', '21:00', CHI), [night], CHI)).toBe('2026-12-01');
    expect(
      workDateForClockIn(
        new Date(zonedToUtc('2026-12-01', '22:00', CHI).getTime() + 120 * 60_000),
        [night],
        CHI,
      ),
    ).toBe('2026-12-01');
  });

  it('more than 120 minutes away it takes the site date of the punch (23:30 and 00:30 local)', () => {
    expect(
      workDateForClockIn(
        new Date(zonedToUtc('2026-12-01', '22:00', CHI).getTime() + 121 * 60_000),
        [night],
        CHI,
      ),
    ).toBe('2026-12-02');
    expect(workDateForClockIn(zonedToUtc('2026-12-01', '23:30', CHI), [], CHI)).toBe('2026-12-01');
    expect(workDateForClockIn(zonedToUtc('2026-12-02', '00:30', CHI), [], CHI)).toBe('2026-12-02');
  });

  it('picks the closest shift when two are near', () => {
    const early = { workDate: '2026-12-02', startAt: zonedToUtc('2026-12-02', '06:00', CHI) };
    const late = { workDate: '2026-12-01', startAt: zonedToUtc('2026-12-02', '04:30', CHI) };
    expect(workDateForClockIn(zonedToUtc('2026-12-02', '05:50', CHI), [late, early], CHI)).toBe('2026-12-02');
  });
});

describe('the open run (forgotten clock outs, 16 hours)', () => {
  const H = 3_600_000;
  const row = (kind: EnginePunch['kind'], hour: number) => ({ kind, at: hour * H });
  const run = (rows: { kind: EnginePunch['kind']; at: number }[], now: number) =>
    currentRun(
      rows,
      now * H,
      (r) => r.kind,
      (r) => r.at,
    ).map((r) => `${r.kind}@${r.at / H}`);

  it('a shift still going is the open run', () => {
    expect(run([row('in', 6), row('break_start', 10)], 11)).toEqual(['in@6', 'break_start@10']);
  });

  it('a clock in more than 16 hours old is a forgotten clock out, not a shift', () => {
    expect(run([row('in', 6), row('break_start', 10)], 6 + 16.5)).toEqual([]);
  });

  it('the next day clock in starts a new run', () => {
    expect(run([row('in', 6), row('break_start', 10), row('in', 30)], 31)).toEqual(['in@30']);
  });
});

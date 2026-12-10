import { describe, expect, it } from 'vitest';
import {
  countEvents,
  describeEvent,
  detectAttendance,
  wholeMinutes,
  type AttendanceInput,
  type AttendancePunch,
} from './attendance';

// A 06:00 to 14:30 shift (UTC for the test; the engine only compares instants).
const START = new Date('2026-12-01T06:00:00Z');
const END = new Date('2026-12-01T14:30:00Z');
const AFTER = new Date('2026-12-02T08:00:00Z');
const at = (hhmmss: string) => new Date(`2026-12-01T${hhmmss}Z`);
const p = (kind: AttendancePunch['kind'], hhmmss: string): AttendancePunch => ({ kind, at: at(hhmmss) });

function run(punches: readonly AttendancePunch[], extra: Partial<AttendanceInput> = {}) {
  return detectAttendance({
    shift: { startAt: START, endAt: END },
    punches,
    lateGraceMinutes: 5,
    earlyOutGraceMinutes: 5,
    timeOff: false,
    calledOut: false,
    now: AFTER,
    ...extra,
  });
}

describe('time/attendance: late at the grace edge', () => {
  it('5 minutes 59 seconds late is on time with a 5 minute grace', () => {
    expect(run([p('in', '06:05:59'), p('out', '14:30:00')])).toEqual([]);
  });
  it('exactly 5 minutes late is on time', () => {
    expect(run([p('in', '06:05:00'), p('out', '14:30:00')])).toEqual([]);
  });
  it('6 minutes late is late, with 6 minutes', () => {
    expect(run([p('in', '06:06:00'), p('out', '14:30:00')])).toEqual([{ kind: 'late', minutes: 6 }]);
  });
  it('17 minutes 40 seconds late counts 17 minutes', () => {
    expect(run([p('in', '06:17:40'), p('out', '14:30:00')])).toEqual([{ kind: 'late', minutes: 17 }]);
  });
  it('a clock in before the start is never late', () => {
    expect(run([p('in', '05:48:00'), p('out', '14:31:00')])).toEqual([]);
  });
  it('a zero grace makes 1 minute late count', () => {
    expect(run([p('in', '06:01:00'), p('out', '14:30:00')], { lateGraceMinutes: 0 })).toEqual([
      { kind: 'late', minutes: 1 },
    ]);
  });
  it('the first clock in counts, not a later one after a mistake', () => {
    expect(
      run([p('in', '06:02:00'), p('out', '06:03:00'), p('in', '06:20:00'), p('out', '14:30:00')]),
    ).toEqual([]);
  });
});

describe('time/attendance: early out at the grace edge', () => {
  it('leaving 5 minutes early is fine', () => {
    expect(run([p('in', '06:00:00'), p('out', '14:25:00')])).toEqual([]);
  });
  it('leaving 5 minutes 30 seconds early is fine (whole minutes)', () => {
    expect(run([p('in', '06:00:00'), p('out', '14:24:30')])).toEqual([]);
  });
  it('leaving 6 minutes early is early', () => {
    expect(run([p('in', '06:00:00'), p('out', '14:24:00')])).toEqual([{ kind: 'early_out', minutes: 6 }]);
  });
  it('leaving 45 minutes early gives 45', () => {
    expect(run([p('in', '06:00:00'), p('out', '13:45:00')])).toEqual([{ kind: 'early_out', minutes: 45 }]);
  });
  it('clocking back in after going out early is not an early out', () => {
    expect(
      run([p('in', '06:00:00'), p('out', '10:00:00'), p('in', '10:30:00'), p('out', '14:30:00')]),
    ).toEqual([]);
  });
  it('a missing clock out is never guessed into an early out', () => {
    expect(run([p('in', '06:00:00'), p('break_start', '10:00:00'), p('break_end', '10:30:00')])).toEqual([]);
  });
  it('late and early on the same shift give both, late first', () => {
    expect(run([p('in', '06:30:00'), p('out', '13:00:00')])).toEqual([
      { kind: 'late', minutes: 30 },
      { kind: 'early_out', minutes: 90 },
    ]);
  });
});

describe('time/attendance: no call no show', () => {
  it('no clock in by the shift end is a no call no show', () => {
    expect(run([])).toEqual([{ kind: 'no_call_no_show', minutes: null }]);
  });
  it('not yet, while the shift is still going', () => {
    expect(run([], { now: at('12:00:00') })).toEqual([]);
  });
  it('at the shift end exactly it counts', () => {
    expect(run([], { now: END })).toEqual([{ kind: 'no_call_no_show', minutes: null }]);
  });
  it('approved time off covering the shift: no event', () => {
    expect(run([], { timeOff: true })).toEqual([]);
  });
  it('called out: no no call no show', () => {
    expect(run([], { calledOut: true })).toEqual([]);
  });
  it('time off also removes a late', () => {
    expect(run([p('in', '07:00:00'), p('out', '14:30:00')], { timeOff: true })).toEqual([]);
  });
  it('a clock in far before the shift belongs to another shift', () => {
    expect(run([p('in', '00:30:00'), p('out', '01:30:00')])).toEqual([
      { kind: 'no_call_no_show', minutes: null },
    ]);
  });
  it('a clock in after the shift end does not save the shift', () => {
    expect(run([p('in', '15:00:00')])).toEqual([{ kind: 'no_call_no_show', minutes: null }]);
  });
});

describe('time/attendance: words and counts', () => {
  it('describes events in plain words', () => {
    expect(describeEvent('late', 12)).toBe('12 minutes late');
    expect(describeEvent('late', 1)).toBe('1 minute late');
    expect(describeEvent('early_out', 45)).toBe('Left 45 minutes early');
    expect(describeEvent('no_call_no_show', null)).toBe('No call, no show');
    expect(describeEvent('called_out', null)).toBe('Called out');
  });
  it('counts leave out excused and voided events', () => {
    const counts = countEvents([
      { kind: 'late', excused: false, voided: false },
      { kind: 'late', excused: true, voided: false },
      { kind: 'no_call_no_show', excused: false, voided: true },
      { kind: 'called_out', excused: false, voided: false },
    ]);
    expect(counts).toEqual({ late: 1, early_out: 0, no_call_no_show: 0, called_out: 1 });
  });
  it('whole minutes never go below zero', () => {
    expect(wholeMinutes(at('06:10:00'), at('06:00:00'))).toBe(0);
  });
});

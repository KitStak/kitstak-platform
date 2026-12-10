import { describe, expect, it } from 'vitest';
import { checkBreaks } from './breaks';
import { CALIFORNIA } from './presets';
import type { Segment } from './segments';

const T0 = Date.parse('2026-12-01T12:00:00Z');

/** A day as [kind, minutes] parts in order. */
function day(parts: readonly (readonly ['work' | 'meal' | 'rest', number])[]): {
  segments: Segment[];
  worked: number;
} {
  let t = T0;
  let worked = 0;
  const segments = parts.map(([kind, minutes]): Segment => {
    const startAt = new Date(t);
    t += minutes * 60_000;
    const seconds = minutes * 60;
    if (kind === 'work') {
      worked += minutes;
      return {
        kind: 'work',
        startAt,
        endAt: new Date(t),
        seconds,
        areaId: null,
        pulseJobId: null,
        breakKind: null,
      };
    }
    const paid = kind === 'rest' || minutes < 20;
    if (paid) worked += minutes;
    return {
      kind: paid ? 'paid_break' : 'unpaid_break',
      startAt,
      endAt: new Date(t),
      seconds,
      areaId: null,
      pulseJobId: null,
      breakKind: kind,
    };
  });
  return { segments, worked };
}

const flags = (parts: Parameters<typeof day>[0]) => {
  const { segments, worked } = day(parts);
  return checkBreaks(CALIFORNIA.breaks, segments, worked).map((check) => `${check.flag}:${check.nth}`);
};

describe('time/breaks (SPEC 4.5, California preset)', () => {
  it('exactly 300 worked minutes with no meal is fine; 301 is a missed meal', () => {
    expect(flags([['work', 300]])).toEqual([]);
    expect(flags([['work', 301]])).toEqual(['meal_missed:1']);
  });

  it('a meal starting at worked minute 300 is in time; at 301 it is missed', () => {
    expect(
      flags([
        ['work', 300],
        ['meal', 30],
        ['work', 180],
      ]),
    ).toEqual([]);
    expect(
      flags([
        ['work', 301],
        ['meal', 30],
        ['work', 180],
      ]),
    ).toEqual(['meal_missed:1']);
  });

  it('a meal under 30 minutes is short', () => {
    expect(
      flags([
        ['work', 240],
        ['meal', 25],
        ['work', 240],
      ]),
    ).toEqual(['meal_short:1']);
    expect(
      flags([
        ['work', 240],
        ['meal', 29],
        ['work', 240],
      ]),
    ).toEqual(['meal_short:1']);
    expect(
      flags([
        ['work', 240],
        ['meal', 30],
        ['work', 240],
      ]),
    ).toEqual([]);
  });

  it('second meal after 600 worked minutes', () => {
    expect(
      flags([
        ['work', 240],
        ['meal', 30],
        ['work', 360],
      ]),
    ).toEqual([]);
    expect(
      flags([
        ['work', 240],
        ['meal', 30],
        ['work', 361],
      ]),
    ).toEqual(['meal_missed:2']);
    expect(
      flags([
        ['work', 240],
        ['meal', 30],
        ['work', 300],
        ['meal', 30],
        ['work', 120],
      ]),
    ).toEqual([]);
  });

  it('rest rules are not checked, and a paid rest break counts as worked time', () => {
    expect(
      flags([
        ['work', 120],
        ['rest', 10],
        ['work', 160],
      ]),
    ).toEqual([]);
    expect(
      flags([
        ['work', 120],
        ['rest', 10],
        ['work', 171],
      ]),
    ).toEqual(['meal_missed:1']);
  });
});

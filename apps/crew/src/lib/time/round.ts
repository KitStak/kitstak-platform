/**
 * Rounding (docs/crew/SPEC.md 4.3), never in the shop's favor. Only `in` and `out` punches round;
 * breaks and switches are exact. The stored punch keeps its real time: the rounded time is worked
 * out when the time card is built, and both are shown. Rounding is on the site's wall clock, so a
 * 15 minute step lands on :00, :15, :30 and :45 in every zone. Pure module.
 */
import type { RoundingMode } from './presets';
import { zoneOffsetMinutes } from './zone';

/** Integer division rounded half away from zero (the Pulse `divRound` rule) for whole numbers. */
export function divRoundInt(n: number, d: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(d) || d <= 0)
    throw new RangeError('divRoundInt needs whole numbers and a divisor above zero');
  const q = Math.floor((2 * Math.abs(n) + d) / (2 * d));
  return n < 0 ? -q : q;
}

/** Whole minutes from seconds, rounded once (SPEC 4.1). */
export const secondsToMinutes = (seconds: number): number => divRoundInt(Math.round(seconds), 60);

/** Hours with two decimals as an integer count of hundredths: `hours100 = divRound(minutes * 100, 60)`. */
export const minutesToHours100 = (minutes: number): number => divRoundInt(minutes * 100, 60);

/** `510` minutes as `"8.50"`. */
export function hoursText(minutes: number): string {
  const hundredths = minutesToHours100(minutes);
  const sign = hundredths < 0 ? '-' : '';
  const value = Math.abs(hundredths);
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`;
}

/**
 * The time a clock in or clock out counts from. `exact` keeps the real time. `nearest` moves it to
 * the nearest step, a tie going the worker's way (in down, out up). `worker_favor` moves a clock in
 * down and a clock out up, to the step.
 */
export function roundPunch(
  at: Date,
  kind: 'in' | 'out',
  mode: RoundingMode,
  increment: number | null,
  timeZone: string,
): Date {
  if (mode === 'exact' || !increment) return new Date(at.getTime());
  const offsetMs = zoneOffsetMinutes(at, timeZone) * 60_000;
  const local = at.getTime() + offsetMs;
  const step = increment * 60_000;
  const below = Math.floor(local / step) * step;
  if (below === local) return new Date(at.getTime());
  const above = below + step;
  let chosen: number;
  if (mode === 'worker_favor') chosen = kind === 'in' ? below : above;
  else {
    const toBelow = local - below;
    const toAbove = above - local;
    if (toBelow === toAbove) chosen = kind === 'in' ? below : above;
    else chosen = toBelow < toAbove ? below : above;
  }
  return new Date(chosen - offsetMs);
}

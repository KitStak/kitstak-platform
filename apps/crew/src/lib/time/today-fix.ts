/**
 * The manager override on the today board (docs/crew/SPEC.md 4.6 and 6.1 `/today`): mark someone as
 * clocked in at a time (default now), or correct the clock in of someone already on the floor. It only
 * picks which fix to open; the write is the same `editPunch` as the time card (a punch edit with a
 * reason and who made it). Pure module, safe in client code. The server check is the only one that counts.
 */
import { canCrew, type CrewRole } from '@/lib/permissions';

export type TodayRowKind = 'here' | 'notHere' | 'done' | 'out';

/** The live clock in of someone on the floor, to correct. */
export interface TodayInPunch {
  readonly id: string;
  readonly workDate: string;
  /** `HH:MM` on the site clock. */
  readonly clock24: string;
  readonly time: string;
  readonly areaId: string | null;
  /** The clock in is on the day after its work date. */
  readonly nextDay: boolean;
}

export type TodayFix =
  | { readonly action: 'add'; readonly workDate: string; readonly suggestedTime: string }
  | { readonly action: 'change'; readonly workDate: string; readonly punch: TodayInPunch };

/** The reader may override times on the board: whoever may fix a time card (supervisor and up). */
export function canOverrideToday(role: CrewRole | null | undefined): boolean {
  return canCrew(role, 'punch:edit');
}

/**
 * Which fix the "Edit time" button opens for a row, or null for no button. A supervisor never fixes
 * their own time card (the server refuses it too), and someone out today has nothing to fix.
 */
export function todayFixFor(input: {
  readonly role: CrewRole | null | undefined;
  readonly readerPersonId: string | null;
  readonly personId: string;
  readonly kind: TodayRowKind;
  readonly today: string;
  readonly nowClock24: string;
  readonly inPunch: TodayInPunch | null;
}): TodayFix | null {
  if (!canOverrideToday(input.role)) return null;
  if (input.role === 'supervisor' && input.readerPersonId === input.personId) return null;
  if (input.kind === 'notHere')
    return { action: 'add', workDate: input.today, suggestedTime: input.nowClock24 };
  if (input.kind === 'here' && input.inPunch)
    return { action: 'change', workDate: input.inPunch.workDate, punch: input.inPunch };
  return null;
}

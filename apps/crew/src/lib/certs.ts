/**
 * Certifications and skills (docs/crew/SPEC.md 4.10), pure so the server, the screens and the tests
 * share them: a card's status in site time (Good, Ending soon, Expired), the end date from the months a
 * type is good for, skill levels in words, the clearance check behind the schedule warnings ("Forklift
 * card ends Dec 10, before this shift on Dec 12.") and which notice a card is due (once when it enters
 * Ending soon, once when it expires).
 *
 * Copy rule: plain 8th grade words, short sentences, never an em dash, en dash or double dash.
 */
import { addDays, formatDate } from './dates';
import type { ScheduleWarning } from './schedule';

export const CERT_STATUSES = ['good', 'ending', 'expired'] as const;
export type CertStatus = (typeof CERT_STATUSES)[number];

export const CERT_STATUS_LABELS: Readonly<Record<CertStatus, string>> = {
  good: 'Good',
  ending: 'Ending soon',
  expired: 'Expired',
};

/** Days a card is warned before it ends when its type says nothing else. */
export const DEFAULT_WARN_DAYS = 30;
/** How far ahead the Ending soon list looks (SPEC 6.1 `/skills`). */
export const ENDING_SOON_DAYS = 60;
/** "Tell me again in a week". */
export const SNOOZE_DAYS = 7;

/**
 * A card's status on `today` (both in site time). `expiresOn` is the last valid day; null never ends.
 * Expired when it ended before today, Ending soon when it ends within `warnDays`, else Good.
 */
export function certStatus(
  expiresOn: string | null,
  today: string,
  warnDays: number = DEFAULT_WARN_DAYS,
): CertStatus {
  if (!expiresOn) return 'good';
  if (expiresOn < today) return 'expired';
  if (expiresOn <= addDays(today, Math.max(0, warnDays))) return 'ending';
  return 'good';
}

/** Whole days from `today` to the last valid day (0 = ends today, negative = already over). */
export function daysLeft(expiresOn: string, today: string): number {
  const ms = Date.parse(`${expiresOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

/** The last valid day of a card earned on `earnedOn` that is good for `months` (Jan 15 plus 36 months ends Jan 14). */
export function expiresFrom(earnedOn: string, months: number): string {
  const [y, m, d] = earnedOn.split('-').map(Number) as [number, number, number];
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const same = new Date(Date.UTC(year, month, Math.min(d, lastDay))).toISOString().slice(0, 10);
  return addDays(same, -1);
}

/** `Dec 10` (no year): how the warnings name a day. */
export function monthDay(date: string): string {
  return formatDate(date).replace(/, \d{4}$/, '');
}

/** "Ends Dec 10, 2026", "Ended Nov 30, 2026", or "Never ends". */
export function endsText(expiresOn: string | null, today: string): string {
  if (!expiresOn) return 'Never ends';
  return expiresOn < today ? `Ended ${formatDate(expiresOn)}` : `Ends ${formatDate(expiresOn)}`;
}

/* Skills ----------------------------------------------------------------------------------------- */

export const SKILL_KINDS = ['kit', 'line', 'program', 'other'] as const;
export type SkillKind = (typeof SKILL_KINDS)[number];
export const SKILL_KIND_LABELS: Readonly<Record<SkillKind, string>> = {
  kit: 'Kit',
  line: 'Line',
  program: 'Program',
  other: 'Other',
};

export const SKILL_LEVELS = [0, 1, 2, 3] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export const SKILL_LEVEL_LABELS: Readonly<Record<SkillLevel, string>> = {
  0: 'In training',
  1: 'Can do it',
  2: 'Skilled',
  3: 'Can train others',
};

export function levelLabel(level: number): string {
  return SKILL_LEVEL_LABELS[level as SkillLevel] ?? 'Not trained';
}

export function isSkillLevel(value: unknown): value is SkillLevel {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3;
}

/* The clearance check ---------------------------------------------------------------------------- */

export type RequirementTarget = 'area' | 'shift_template' | 'shift';
export const REQUIREMENT_TARGET_LABELS: Readonly<Record<RequirementTarget, string>> = {
  area: 'Area',
  shift_template: 'Shift template',
  shift: 'Shift',
};

/** What a shift needs, after its area, template and own requirements are put together. */
export type NeededItem =
  | { readonly kind: 'cert'; readonly typeId: string; readonly typeName: string }
  | {
      readonly kind: 'skill';
      readonly skillId: string;
      readonly skillName: string;
      readonly minLevel: number;
    };

/** Joins requirements from several places: a card once, a skill once at the highest level asked. */
export function mergeNeeds(items: readonly NeededItem[]): NeededItem[] {
  const out = new Map<string, NeededItem>();
  for (const item of items) {
    const key = item.kind === 'cert' ? `c:${item.typeId}` : `s:${item.skillId}`;
    const had = out.get(key);
    if (!had) out.set(key, item);
    else if (item.kind === 'skill' && had.kind === 'skill' && item.minLevel > had.minLevel)
      out.set(key, item);
  }
  return [...out.values()];
}

export interface HeldCert {
  readonly typeId: string;
  readonly earnedOn: string | null;
  readonly expiresOn: string | null;
}

/** The card of a type that lasts longest (never ending beats any date). */
export function bestCert(certs: readonly HeldCert[], typeId: string): HeldCert | null {
  let best: HeldCert | null = null;
  for (const cert of certs) {
    if (cert.typeId !== typeId) continue;
    if (!best) best = cert;
    else if (best.expiresOn !== null && (cert.expiresOn === null || cert.expiresOn > best.expiresOn))
      best = cert;
  }
  return best;
}

export interface ClearanceInput {
  readonly needs: readonly NeededItem[];
  readonly certs: readonly HeldCert[];
  /** Skill id to level. */
  readonly skills: ReadonlyMap<string, number>;
  /** The shift's work date (site time). */
  readonly shiftDate: string;
  /** Today in site time. */
  readonly today: string;
}

/**
 * Every "not cleared" warning for a person on a shift (SPEC 4.10): a required card missing, already
 * expired, ending before the shift date or earned after it; a skill missing or below the level asked.
 * Warnings, not blocks: putting the person on anyway needs a typed reason.
 */
export function clearanceCheck(input: ClearanceInput): ScheduleWarning[] {
  const out: ScheduleWarning[] = [];
  for (const need of mergeNeeds(input.needs)) {
    if (need.kind === 'cert') {
      const held = bestCert(input.certs, need.typeId);
      if (!held) out.push({ kind: 'not_cleared', text: `No ${need.typeName} card on file.` });
      else if (held.expiresOn && held.expiresOn < input.today)
        out.push({
          kind: 'not_cleared',
          text: `${need.typeName} card ended ${monthDay(held.expiresOn)}. It has expired.`,
        });
      else if (held.expiresOn && held.expiresOn < input.shiftDate)
        out.push({
          kind: 'not_cleared',
          text: `${need.typeName} card ends ${monthDay(held.expiresOn)}, before this shift on ${monthDay(input.shiftDate)}.`,
        });
      else if (held.earnedOn && held.earnedOn > input.shiftDate)
        out.push({
          kind: 'not_cleared',
          text: `${need.typeName} card starts ${monthDay(held.earnedOn)}, after this shift on ${monthDay(input.shiftDate)}.`,
        });
      continue;
    }
    const level = input.skills.get(need.skillId);
    if (level === undefined)
      out.push({
        kind: 'not_cleared',
        text: `Not trained on ${need.skillName} yet. This shift needs ${levelLabel(need.minLevel)}.`,
      });
    else if (level < need.minLevel)
      out.push({
        kind: 'not_cleared',
        text: `${need.skillName} is at ${levelLabel(level)}. This shift needs ${levelLabel(need.minLevel)}.`,
      });
  }
  return out;
}

/* Notices ---------------------------------------------------------------------------------------- */

export interface NoticeState {
  readonly expiresOn: string | null;
  readonly warnDays: number;
  readonly warnedSoonAt: Date | string | null;
  readonly warnedExpiredAt: Date | string | null;
}

/**
 * The notice a card is due today, if any: `expired` once when it is over, `soon` once when it enters
 * Ending soon. A card first seen already expired gets only the expired notice.
 */
export function certNoticeDue(state: NoticeState, today: string): 'soon' | 'expired' | null {
  const status = certStatus(state.expiresOn, today, state.warnDays);
  if (status === 'expired') return state.warnedExpiredAt ? null : 'expired';
  if (status === 'ending') return state.warnedSoonAt ? null : 'soon';
  return null;
}

/**
 * Reads the period out of a typed question: "last quarter", "since September", "Q1 2025", "2025".
 * Plain rules, no model. Everything is whole calendar days, and "today" is handed in, so the same
 * text always gives the same dates and every rule can be tested.
 *
 * A week runs Monday to Sunday. "This month" and the like are the whole calendar period, also the
 * days still to come. A month or quarter named without a year is the latest one that has started.
 *
 * A month, a quarter or a year can also be part of a name ("May Foods", "Q3 Logistics", "Studio
 * 2000"). Such a word is read as a period only where a period stands in a question: at its end, at
 * its start, or after "in", "during" or "since". Anywhere else it is left in the name, because the
 * answer is money and a wrong customer over wrong dates is worse than no answer.
 */

/** A calendar day, months counted from 1. */
export interface Day {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** First and last day, both included, as YYYY-MM-DD. */
export interface Period {
  readonly from: string;
  readonly to: string;
}

export interface FoundPeriod {
  readonly period: Period;
  /** The text with the period words taken out. */
  readonly rest: string;
}

/** The period a question gets when it names none. */
export const DEFAULT_PERIOD_WORDS = 'this month';

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Full names, three letter forms, and "sept". */
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
/** A year standing alone: not part of a longer number, a code or a job number such as J-2025. */
const YEAR = '(20\\d{2})';
const BEFORE = '(?<![\\w-])';
const AFTER = '(?![\\w-])';
/** A word such as "in" right before the period belongs to it: "in September", "for last quarter". */
const LEAD = '(?:(?:in|for|during|over|from)\\s+)?';
const MS_PER_DAY = 86_400_000;

function toDate(day: Day): Date {
  return new Date(Date.UTC(day.year, day.month - 1, day.day));
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: Day, count: number): Date {
  return new Date(toDate(day).getTime() + count * MS_PER_DAY);
}

/** Month `month` (1 to 12, or outside it: 0 is December of the year before) of `year`, whole. */
function wholeMonths(year: number, month: number, count = 1): Period {
  return {
    from: iso(new Date(Date.UTC(year, month - 1, 1))),
    to: iso(new Date(Date.UTC(year, month - 1 + count, 0))),
  };
}

function quarterOf(month: number): number {
  return Math.floor((month - 1) / 3) + 1;
}

function wholeQuarter(year: number, quarter: number): Period {
  return wholeMonths(year, (quarter - 1) * 3 + 1, 3);
}

function monthNumber(word: string): number {
  return MONTH_NAMES.findIndex((name) => name.startsWith(word.slice(0, 3))) + 1;
}

/** The year of the latest `month` that has started by `today`. */
function latestYearOfMonth(month: number, today: Day): number {
  return month <= today.month ? today.year : today.year - 1;
}

/** `nameLike`: the words could be part of a name, so they count only where a period stands (see the top). */
type Rule = readonly [
  pattern: string,
  read: (match: RegExpExecArray, today: Day) => Period,
  nameLike?: boolean,
];

function relative(unit: string, back: number, today: Day): Period {
  if (unit === 'week') {
    const sinceMonday = (toDate(today).getUTCDay() + 6) % 7;
    return {
      from: iso(addDays(today, -sinceMonday - back * 7)),
      to: iso(addDays(today, 6 - sinceMonday - back * 7)),
    };
  }
  if (unit === 'month') return wholeMonths(today.year, today.month - back);
  if (unit === 'quarter') return wholeMonths(today.year, (quarterOf(today.month) - 1 - back) * 3 + 1, 3);
  return wholeMonths(today.year - back, 1, 12);
}

/** Tried in this order; the first that matches wins, so the longer forms come first. */
const RULES: readonly Rule[] = [
  [
    `since\\s+${MONTH}(?:\\s+${YEAR})?`,
    (m, today) => {
      const month = monthNumber(m[1]!);
      const year = m[2] ? Number(m[2]) : latestYearOfMonth(month, today);
      return { from: wholeMonths(year, month).from, to: iso(toDate(today)) };
    },
  ],
  [`${LEAD}${MONTH}\\s+${YEAR}`, (m) => wholeMonths(Number(m[2]), monthNumber(m[1]!)), true],
  [
    `${LEAD}q([1-4])(?:\\s+${YEAR})?`,
    (m, today) => {
      const quarter = Number(m[1]);
      const year = m[2] ? Number(m[2]) : quarter <= quarterOf(today.month) ? today.year : today.year - 1;
      return wholeQuarter(year, quarter);
    },
    true,
  ],
  [
    `${LEAD}(this|last)\\s+(week|month|quarter|year)`,
    (m, today) => relative(m[2]!, m[1] === 'last' ? 1 : 0, today),
  ],
  [
    `(?:year\\s+to\\s+date|ytd)`,
    (_m, today) => ({ from: wholeMonths(today.year, 1).from, to: iso(toDate(today)) }),
  ],
  [
    `${LEAD}(?:the\\s+)?(?:last|past)\\s+([1-9]\\d{0,2})\\s+days`,
    (m, today) => ({ from: iso(addDays(today, 1 - Math.max(1, Number(m[1])))), to: iso(toDate(today)) }),
  ],
  [`today`, (_m, today) => ({ from: iso(toDate(today)), to: iso(toDate(today)) })],
  [`yesterday`, (_m, today) => ({ from: iso(addDays(today, -1)), to: iso(addDays(today, -1)) })],
  [
    `${LEAD}${MONTH}`,
    (m, today) => {
      const month = monthNumber(m[1]!);
      return wholeMonths(latestYearOfMonth(month, today), month);
    },
    true,
  ],
  [`${LEAD}${YEAR}`, (m) => wholeMonths(Number(m[1]), 1, 12), true],
];

/** Words that can only start a period: "in May" is a month, "for May Foods" may be a customer. */
const PERIOD_LEAD = /^(?:in|during|since)\s/;
/** What may follow the last word of a question. */
const ONLY_AN_ENDING = /^[\s?.!]*(?:please)?[\s?.!]*$/;

function standsAsPeriod(clean: string, match: RegExpMatchArray): boolean {
  const start = match.index ?? 0;
  return (
    start === 0 || PERIOD_LEAD.test(match[0]) || ONLY_AN_ENDING.test(clean.slice(start + match[0].length))
  );
}

/** The first period named in `text`, and the text without those words. Null when it names none. */
export function parsePeriod(text: string, today: Day): FoundPeriod | null {
  const clean = text.toLowerCase().replace(/\s+/g, ' ').trim();
  for (const [pattern, read, nameLike] of RULES) {
    const match = [...clean.matchAll(new RegExp(`${BEFORE}${pattern}${AFTER}`, 'g'))].find(
      (found) => !nameLike || standsAsPeriod(clean, found),
    );
    if (!match) continue;
    const rest = `${clean.slice(0, match.index)} ${clean.slice(match.index + match[0].length)}`
      .replace(/\s+/g, ' ')
      .trim();
    return { period: read(match, today), rest };
  }
  return null;
}

function label(isoDay: string, withYear: boolean): string {
  const [year, month, day] = isoDay.split('-').map(Number) as [number, number, number];
  return `${MONTH_LABELS[month - 1]} ${day}${withYear ? `, ${year}` : ''}`;
}

/** "Jul 1 to Sep 30, 2026", for the line that restates the question. */
export function formatPeriod(period: Period): string {
  if (period.from === period.to) return label(period.from, true);
  const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
  return `${label(period.from, !sameYear)} to ${label(period.to, true)}`;
}

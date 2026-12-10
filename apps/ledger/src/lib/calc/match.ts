/**
 * Bank match suggestions (docs/ledger/SPEC.md 4.9). Ledger suggests; a person confirms. Pure, so
 * the screen, the seed and the tests agree. Every amount is the record's effect on THIS account,
 * money in positive (a bill payment from Checking is negative on Checking).
 *
 *   money in      a deposit already recorded (or a payment straight to the bank, or a transfer in);
 *                 else one payment or a set of payments waiting in "Payments not deposited yet":
 *                 dated from 10 days before to 3 days after the line; a set has at most 6 payments
 *                 from the 20 nearest.
 *   money out     a bill payment, a reimbursement payment, a refund or a transfer out: dated from 10
 *                 days before to 3 days after the line (the check clears after it is written). A
 *                 check number match wins.
 *   card charge   an approved card expense (or a bill paid on the card): 3 days either side; the
 *                 merchant words count.
 *   transfer      an equal and opposite line in another of your accounts, 3 days either side.
 *
 * Ranked: a check number match first, then a record already in Ledger before a set of payments
 * (one payment before two), then fewest days apart, then the description naming an invoice number
 * or a customer or vendor, then the record's date and id so the order never wobbles.
 */
import { daysBetween } from '@/lib/dates';
import type { Cents } from '@/lib/money';

export const MATCH_RULES = {
  /** A record dated up to this many days BEFORE the bank line (money in and bank money out). */
  daysBefore: 10,
  /** A record dated up to this many days AFTER the bank line. */
  daysAfter: 3,
  /** Card charges and transfers: this many days either side. */
  daysEitherSide: 3,
  setMaxPayments: 6,
  setNearest: 20,
  /** Sets kept per line, best first. */
  setKeep: 3,
  /** Suggestions kept per line. */
  keep: 6,
} as const;

export type MatchEntityType =
  | 'payment'
  | 'deposit'
  | 'bill_payment'
  | 'expense'
  | 'reimbursement_payment'
  | 'refund'
  | 'transfer'
  | 'journal_entry';

export interface MatchLine {
  readonly id: string;
  readonly postedOn: string;
  /** Money in positive. */
  readonly amountCents: Cents;
  readonly description: string;
  readonly checkNumber: string | null;
  readonly accountKind: 'bank' | 'card';
}

/** A record already in Ledger that moved money in or out of this account. */
export interface MatchRecord {
  readonly type: Exclude<MatchEntityType, 'journal_entry'>;
  readonly id: string;
  readonly date: string;
  /** Its effect on this account, money in positive. */
  readonly amountCents: Cents;
  /** "PMT-1003 from Copperline Coffee Co." */
  readonly label: string;
  /** Numbers and names the bank description may hold. */
  readonly words: readonly string[];
  /** The check number or reference written on it. */
  readonly reference: string | null;
}

/** A payment waiting in "Payments not deposited yet". */
export interface WaitingPayment {
  readonly id: string;
  readonly date: string;
  readonly amountCents: Cents;
  readonly label: string;
  readonly words: readonly string[];
}

/** An unmatched line in another of your bank or card accounts. */
export interface OtherLine {
  readonly id: string;
  readonly bankAccountId: string;
  readonly accountName: string;
  readonly postedOn: string;
  readonly amountCents: Cents;
  readonly description: string;
}

export interface MatchPools {
  readonly records: readonly MatchRecord[];
  readonly waiting: readonly WaitingPayment[];
  readonly otherLines: readonly OtherLine[];
}

interface Rank {
  /** 0 check number, 1 record in Ledger, 2 one waiting payment, 3 a set, 4 a transfer to make. */
  readonly tier: number;
  readonly daysApart: number;
  readonly wordHits: number;
  readonly size: number;
  readonly tieBreak: string;
}

export type Suggestion =
  | ({ readonly kind: 'record'; readonly record: MatchRecord; readonly reasons: readonly string[] } & Rank)
  | ({
      readonly kind: 'payments';
      readonly payments: readonly WaitingPayment[];
      readonly reasons: readonly string[];
    } & Rank)
  | ({
      readonly kind: 'transfer_pair';
      readonly line: OtherLine;
      readonly reasons: readonly string[];
    } & Rank);

const STOP = new Set([
  'the',
  'and',
  'inc',
  'llc',
  'ltd',
  'co',
  'corp',
  'company',
  'from',
  'for',
  'payment',
  'deposit',
  'pos',
  'purchase',
  'debit',
  'credit',
  'card',
  'ach',
  'check',
]);

/** Upper case words of 3 or more letters or digits, without filler words. `INV-1042` gives `INV1042` and `1042`. */
export function matchWords(text: string): Set<string> {
  const out = new Set<string>();
  const upper = text.toUpperCase();
  for (const token of upper.split(/[^A-Z0-9-]+/)) {
    if (!token) continue;
    const joined = token.replace(/-/g, '');
    if (joined.length >= 3 && !STOP.has(joined.toLowerCase())) out.add(joined);
    for (const part of token.split('-')) if (part.length >= 3 && !STOP.has(part.toLowerCase())) out.add(part);
  }
  return out;
}

function hits(description: Set<string>, words: readonly string[]): number {
  let count = 0;
  const seen = new Set<string>();
  for (const word of words) {
    for (const part of matchWords(word)) {
      if (seen.has(part)) continue;
      seen.add(part);
      if (description.has(part)) count += 1;
    }
  }
  return count;
}

const digits = (text: string | null | undefined) => (text ?? '').replace(/\D/g, '').replace(/^0+/, '');

/** True when the bank's check number and the record's reference are the same check. */
export function sameCheck(
  lineCheck: string | null,
  lineDescription: string,
  reference: string | null,
): boolean {
  const ref = digits(reference);
  if (!ref) return false;
  if (digits(lineCheck) === ref) return true;
  const named = /\b(?:CHECK|CHK|CHQ)\s*#?\s*(\d+)/i.exec(lineDescription)?.[1];
  return named ? digits(named) === ref : false;
}

/** Days from the record to the line: positive when the record came first. */
export const daysFrom = (recordDate: string, lineDate: string): number => daysBetween(recordDate, lineDate);

/** Is a record dated `recordDate` in the window of this line (SPEC 4.9)? */
export function inWindow(
  line: Pick<MatchLine, 'postedOn' | 'accountKind' | 'amountCents'>,
  recordDate: string,
  type: MatchRecord['type'] | 'payments' | 'transfer_pair',
): boolean {
  const d = daysFrom(recordDate, line.postedOn);
  const eitherSide =
    type === 'transfer' ||
    type === 'transfer_pair' ||
    (line.accountKind === 'card' && line.amountCents < BigInt(0));
  if (eitherSide) return Math.abs(d) <= MATCH_RULES.daysEitherSide;
  return d >= -MATCH_RULES.daysAfter && d <= MATCH_RULES.daysBefore;
}

export function compareRank(a: Rank, b: Rank): number {
  return (
    a.tier - b.tier ||
    a.daysApart - b.daysApart ||
    b.wordHits - a.wordHits ||
    a.size - b.size ||
    a.tieBreak.localeCompare(b.tieBreak)
  );
}

/**
 * Every exact set of 1 to 6 waiting payments (from the 20 nearest by date) that adds up to `target`.
 * Depth first with pruning on the running sum, so it stays fast.
 */
export function paymentSets(
  target: Cents,
  payments: readonly WaitingPayment[],
  lineDate: string,
  limit = 50,
): WaitingPayment[][] {
  if (target <= BigInt(0)) return [];
  const nearest = [...payments]
    .filter((payment) => payment.amountCents > BigInt(0) && payment.amountCents <= target)
    .sort(
      (a, b) =>
        Math.abs(daysFrom(a.date, lineDate)) - Math.abs(daysFrom(b.date, lineDate)) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, MATCH_RULES.setNearest)
    .sort((a, b) =>
      a.amountCents === b.amountCents ? a.id.localeCompare(b.id) : a.amountCents > b.amountCents ? -1 : 1,
    );
  const out: WaitingPayment[][] = [];
  const pick: WaitingPayment[] = [];
  const walk = (start: number, sum: Cents) => {
    if (out.length >= limit) return;
    if (sum === target && pick.length > 0) {
      out.push([...pick]);
      return;
    }
    if (pick.length >= MATCH_RULES.setMaxPayments) return;
    for (let i = start; i < nearest.length; i += 1) {
      const next = sum + nearest[i]!.amountCents;
      if (next > target) continue;
      pick.push(nearest[i]!);
      walk(i + 1, next);
      pick.pop();
      if (out.length >= limit) return;
    }
  };
  walk(0, BigInt(0));
  return out;
}

const fmtDays = (days: number) =>
  days === 0 ? 'same day' : `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} apart`;

/** The suggestions for one bank line, best first (SPEC 4.9). Only exact amounts are ever suggested. */
export function suggestMatches(
  line: MatchLine,
  pools: MatchPools,
  options: { readonly sets?: 'always' | 'if_needed' | 'never' } = {},
): Suggestion[] {
  const words = matchWords(line.description);
  const out: Suggestion[] = [];
  for (const record of pools.records) {
    if (record.amountCents !== line.amountCents) continue;
    if (!inWindow(line, record.date, record.type)) continue;
    const check =
      line.amountCents < BigInt(0) && sameCheck(line.checkNumber, line.description, record.reference);
    const daysApart = Math.abs(daysFrom(record.date, line.postedOn));
    const wordHits = hits(words, record.words);
    const reasons = [
      'Same amount',
      check ? `Check ${digits(record.reference)}` : null,
      fmtDays(daysApart),
      wordHits > 0 ? 'The bank names it' : null,
    ].filter((x): x is string => Boolean(x));
    out.push({
      kind: 'record',
      record,
      reasons,
      tier: check ? 0 : 1,
      daysApart,
      wordHits,
      size: 1,
      tieBreak: `${record.date}|${record.id}`,
    });
  }
  const setsWanted = options.sets ?? 'if_needed';
  if (
    line.amountCents > BigInt(0) &&
    line.accountKind === 'bank' &&
    setsWanted !== 'never' &&
    (setsWanted === 'always' || out.length === 0)
  ) {
    const near = pools.waiting.filter((payment) => inWindow(line, payment.date, 'payments'));
    const sets = paymentSets(line.amountCents, near, line.postedOn)
      .map((set) => {
        const daysApart = Math.max(...set.map((payment) => Math.abs(daysFrom(payment.date, line.postedOn))));
        const wordHits = set.reduce((sum, payment) => sum + hits(words, payment.words), 0);
        const reasons = [
          'Same amount',
          set.length === 1 ? 'Waiting to be deposited' : `${set.length} payments waiting to be deposited`,
          daysApart === 0 ? 'same day' : `within ${daysApart} ${daysApart === 1 ? 'day' : 'days'}`,
          wordHits > 0 ? 'The bank names it' : null,
        ].filter((x): x is string => Boolean(x));
        const sorted = [...set].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
        return {
          kind: 'payments' as const,
          payments: sorted,
          reasons,
          tier: set.length === 1 ? 2 : 3,
          daysApart,
          wordHits,
          size: set.length,
          tieBreak: sorted.map((payment) => payment.id).join(','),
        };
      })
      .sort(compareRank)
      .slice(0, MATCH_RULES.setKeep);
    out.push(...sets);
  }
  for (const other of pools.otherLines) {
    if (other.amountCents !== -line.amountCents) continue;
    if (!inWindow(line, other.postedOn, 'transfer_pair')) continue;
    const daysApart = Math.abs(daysFrom(other.postedOn, line.postedOn));
    out.push({
      kind: 'transfer_pair',
      line: other,
      reasons: ['Same amount the other way', `in ${other.accountName}`, fmtDays(daysApart)],
      tier: 4,
      daysApart,
      wordHits: 0,
      size: 1,
      tieBreak: `${other.postedOn}|${other.id}`,
    });
  }
  return out.sort(compareRank).slice(0, MATCH_RULES.keep);
}

/** The record ids a suggestion uses, for keeping one record on one line. */
export function suggestionKeys(suggestion: Suggestion): string[] {
  if (suggestion.kind === 'record') return [`${suggestion.record.type}:${suggestion.record.id}`];
  if (suggestion.kind === 'payments') return suggestion.payments.map((payment) => `waiting:${payment.id}`);
  return [`line:${suggestion.line.id}`];
}

/**
 * Suggestions for many lines at once, so one record is offered to one line only: lines whose best
 * suggestion is strongest pick first, and a line whose records are taken falls to its next one.
 * Each line keeps its full list for "Pick another"; `best` is what the screen offers to confirm.
 */
export function assignSuggestions(
  lines: readonly MatchLine[],
  pools: MatchPools,
): Map<string, { readonly best: Suggestion | null; readonly all: readonly Suggestion[] }> {
  const lists = new Map(
    lines.map((line) => [
      line.id,
      suggestMatches(line, {
        ...pools,
        otherLines: pools.otherLines.filter((other) => other.id !== line.id),
      }),
    ]),
  );
  const order = [...lines].sort((a, b) => {
    const sa = lists.get(a.id)?.[0];
    const sb = lists.get(b.id)?.[0];
    if (!sa || !sb) return sa ? -1 : sb ? 1 : a.id.localeCompare(b.id);
    return compareRank(sa, sb) || a.postedOn.localeCompare(b.postedOn) || a.id.localeCompare(b.id);
  });
  const taken = new Set<string>();
  const out = new Map<string, { best: Suggestion | null; all: readonly Suggestion[] }>();
  const paired = new Map<string, Suggestion>();
  for (const line of order) {
    const all = lists.get(line.id) ?? [];
    const preset = paired.get(line.id);
    if (preset) {
      out.set(line.id, { best: preset, all });
      continue;
    }
    const best =
      all.find(
        (suggestion) =>
          suggestionKeys(suggestion).every((key) => !taken.has(key)) && !taken.has(`line:${line.id}`),
      ) ?? null;
    if (best) {
      for (const key of suggestionKeys(best)) taken.add(key);
      if (best.kind === 'transfer_pair') {
        // The pair is one suggestion seen from both lines.
        taken.add(`line:${line.id}`);
        const mirror = (lists.get(best.line.id) ?? []).find(
          (suggestion) => suggestion.kind === 'transfer_pair' && suggestion.line.id === line.id,
        );
        if (mirror) paired.set(best.line.id, mirror);
      }
    }
    out.set(line.id, { best, all });
  }
  return out;
}

/** First active rule whose words appear in the description (case does not matter). */
export function ruleFor<
  T extends {
    readonly contains: string;
    readonly active: boolean;
    readonly bankAccountId: string | null;
    readonly position: number;
  },
>(rules: readonly T[], description: string, bankAccountId: string): T | null {
  const text = description.toLowerCase();
  return (
    [...rules]
      .filter((rule) => rule.active && (rule.bankAccountId === null || rule.bankAccountId === bankAccountId))
      .sort((a, b) => a.position - b.position)
      .find((rule) => rule.contains.trim() !== '' && text.includes(rule.contains.trim().toLowerCase())) ??
    null
  );
}

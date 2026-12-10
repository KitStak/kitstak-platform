/** Words and numbers of the Overhead page. Pure, so the view and its tests agree. */
import { COST_CATEGORY_LABELS } from '@/lib/constants';
import { formatMoney, formatMoneyWhole } from '@/lib/format';
import type { CompanyCostCategoryKey, OverheadSourceCounts, OverheadSourceKind } from '@/lib/types';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** "March 2026". */
export function monthLabel(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;
}

/** "Mar 26", for narrow table headers. */
export function monthShort(month: string): string {
  return `${(MONTHS[Number(month.slice(5, 7)) - 1] ?? '').slice(0, 3)} ${month.slice(2, 4)}`;
}

/** "March". */
export function monthWord(month: string): string {
  return MONTHS[Number(month.slice(5, 7)) - 1] ?? month;
}

export const categoryLabel = (category: CompanyCostCategoryKey): string => COST_CATEGORY_LABELS[category];

/** Money for a cell: whole dollars from $10,000 up, "Hidden" when the role hides money. */
export function money(cents: number | null, hidden: boolean, empty = 'No numbers yet'): string {
  if (cents === null) return hidden ? 'Hidden' : empty;
  return Math.abs(cents) >= 1_000_000 ? formatMoneyWhole(cents) : formatMoney(cents);
}

const SOURCE_WORDS: Readonly<Record<OverheadSourceKind, readonly [string, string]>> = {
  typed: ['typed in', 'typed in'],
  imported: ['imported', 'imported'],
  repeating: ['made by a repeating cost', 'made by repeating costs'],
  ledger: ['sent by Ledger', 'sent by Ledger'],
  other: ['from another app', 'from other apps'],
};

/** "3 typed in, 2 sent by Ledger", or null with no rows. */
export function sourceSentence(sources: OverheadSourceCounts): string | null {
  const parts = (Object.keys(SOURCE_WORDS) as OverheadSourceKind[])
    .filter((kind) => sources[kind] > 0)
    .map((kind) => `${sources[kind]} ${SOURCE_WORDS[kind][sources[kind] === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(', ') : null;
}

/** Share of paid hours that were not on a job, in basis points. Null with no hours. */
export function notOnJobShareBp(directHours: string, indirectHours: string): number | null {
  const direct = Number(directHours);
  const indirect = Number(indirectHours);
  const total = direct + indirect;
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.round((indirect / total) * 10000);
}

/** "Last day of the month" or "Day 5". */
export const runDayLabel = (dayOfMonth: number | null): string =>
  dayOfMonth === null ? 'Last day of the month' : `Day ${dayOfMonth} of each month`;

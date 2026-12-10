/**
 * The answer to an overhead question as table lines and one sentence. PURE: the server fills it with
 * the numbers the app's own bridge read (Pulse or Ledger), and no model writes a word of it.
 */
import { formatPeriod, type Period } from './period';
import { moneyText } from './sentence';
import type { OverheadLine } from './types';

/** The company cost categories both apps share, in the words a person reads. */
const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  rent: 'Rent',
  utilities: 'Utilities',
  equipment: 'Equipment',
  salaried_staff: 'Salaried staff',
  insurance: 'Insurance',
  other: 'Other',
};

export const OVERHEAD_SOURCE_NAMES = { pulse: 'Pulse', ledger: 'Ledger' } as const;
export type OverheadSource = keyof typeof OVERHEAD_SOURCE_NAMES;

export function categoryLabel(category: string): string {
  return (
    CATEGORY_LABELS[category] ?? category.replace(/_/g, ' ').replace(/^./, (first) => first.toUpperCase())
  );
}

/** One line per category, biggest first. A tie keeps the order the app gave. */
export function overheadLines(
  byCategory: readonly { readonly category: string; readonly cents: number }[],
): OverheadLine[] {
  return byCategory
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.cents - a.row.cents || a.index - b.index)
    .map(({ row }) => ({ category: row.category, label: categoryLabel(row.category), cents: row.cents }));
}

/** "from Jul 1 to Sep 30, 2026", or "on Dec 2, 2026" for one day. */
function when(period: Period): string {
  return `${period.from === period.to ? 'on' : 'from'} ${formatPeriod(period)}`;
}

export function overheadSentence(input: {
  readonly source: OverheadSource;
  readonly period: Period;
  readonly totalCents: number;
  readonly lines: readonly OverheadLine[];
}): string {
  const { source, period, totalCents, lines } = input;
  if (totalCents === 0 && lines.every((line) => line.cents === 0))
    return `No overhead is recorded in ${OVERHEAD_SOURCE_NAMES[source]} ${when(period)}.`;
  const biggest = lines[0];
  const most =
    biggest && biggest.cents > 0 && lines.length > 1
      ? `, most of it ${biggest.label.toLowerCase()} (${moneyText(biggest.cents)})`
      : '';
  return `Overhead was ${moneyText(totalCents)} ${when(period)}${most}.`;
}

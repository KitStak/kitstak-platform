/**
 * The words on the KitStak Ledger tile of the launcher (docs/ledger/SPEC.md 9.7). PURE, so the sentences are tested without a database. A person who
 * may not see money owed to the business (or bills it owes) gets no words about it at all.
 */
export const LEDGER_TILE_NAME = 'KitStak Ledger';
export const LEDGER_TILE_TAGLINE = 'Bill it. Pay it. Close it.';

/** The money counts as `getMoneyTiles` in `@kitstak/ledger-bridge` answers them (cents as text). */
export interface LedgerTileCounts {
  readonly seesAr: boolean;
  readonly seesAp: boolean;
  readonly owedToYouCents: string | null;
  readonly pastDueCents: string | null;
  readonly pastDueCount: number | null;
  readonly billsDueSoonCents: string | null;
  readonly billsDueSoonCount: number | null;
  /** Bills already past their due date. Left out by older bridges: then only the next 7 days count. */
  readonly billsPastDueCents?: string | null;
  readonly billsPastDueCount: number | null;
}

const WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

/** Whole dollars from cents as text ("$12,400"); "$0" for anything that is not a number. */
export function wholeDollars(cents: string | null): string {
  const value = Number(cents ?? '0');
  return WHOLE.format(Number.isFinite(value) ? Math.round(value / 100) : 0);
}

const count = (n: number | null, one: string, many: string): string => {
  const value = Math.max(0, Math.trunc(n ?? 0));
  return `${value} ${value === 1 ? one : many}`;
};

/** The one line of numbers under the tagline, or null when this person sees neither side. */
export function ledgerTileStat(counts: LedgerTileCounts | null): string | null {
  if (!counts) return null;
  const parts: string[] = [];
  if (counts.seesAr) parts.push(`${wholeDollars(counts.owedToYouCents)} owed to you`);
  if (counts.seesAp) {
    const late = Math.max(0, Math.trunc(counts.billsPastDueCount ?? 0));
    parts.push(
      late > 0
        ? `${count(late, 'bill', 'bills')} past due`
        : `${count(counts.billsDueSoonCount, 'bill', 'bills')} due this week`,
    );
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

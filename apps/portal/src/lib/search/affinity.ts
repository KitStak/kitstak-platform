import type { SearchKind, SearchResult } from './types';

/** What the person has opened before: one link, how often, when last. */
export interface PickStat {
  readonly href: string;
  readonly kind: SearchKind;
  readonly pickCount: number;
  readonly lastPickedAt: Date;
}

/** A pick loses half its weight every this many days, so old habits fade. */
export const HALF_LIFE_DAYS = 14;
/** The most a record the person opens often can add. Text match scores run from 20 to about 250. */
export const MAX_RECORD_BOOST = 60;
/** The most a kind the person mostly opens can add (they open orders all day: orders come first). */
export const MAX_KIND_BOOST = 15;
/** A link the person always opens after typing this: it goes above every other match. */
export const SHORTCUT_BOOST = 200;
/** Fewer weighted picks than this say too little about what kind of thing the person likes. */
const MIN_PICKS_FOR_KIND = 3;
const DAY_MS = 86_400_000;

/** How much a link counts: its picks, each halved for every `HALF_LIFE_DAYS` since the last one. */
export function frecency(stat: PickStat, now: Date): number {
  const days = Math.max(0, (now.getTime() - stat.lastPickedAt.getTime()) / DAY_MS);
  return stat.pickCount * 0.5 ** (days / HALF_LIFE_DAYS);
}

/**
 * The rows with a `boost` for what this person opens: a record they opened often and lately, and
 * a kind of thing they mostly open. The boost only reorders rows that already match the text: a
 * row that does not match never shows, however often it was opened.
 */
export function withAffinity(
  results: readonly SearchResult[],
  picks: readonly PickStat[],
  now: Date,
  shortcuts: ReadonlySet<string> = new Set(),
): readonly SearchResult[] {
  if (picks.length === 0 && shortcuts.size === 0) return results;
  const byHref = new Map<string, number>();
  const byKind = new Map<SearchKind, number>();
  let total = 0;
  for (const pick of picks) {
    const weight = frecency(pick, now);
    byHref.set(pick.href, (byHref.get(pick.href) ?? 0) + weight);
    byKind.set(pick.kind, (byKind.get(pick.kind) ?? 0) + weight);
    total += weight;
  }
  return results.map((result) => {
    const record = Math.min(MAX_RECORD_BOOST, 20 * Math.log2(1 + (byHref.get(result.href) ?? 0)));
    const kind = total >= MIN_PICKS_FOR_KIND ? MAX_KIND_BOOST * ((byKind.get(result.kind) ?? 0) / total) : 0;
    const boost = Math.round(record + kind) + (shortcuts.has(result.href) ? SHORTCUT_BOOST : 0);
    return boost > 0 ? { ...result, boost } : result;
  });
}

/** A remembered row with what the ranking knows about it. */
export interface RememberedRow {
  readonly result: SearchResult;
  readonly stat: PickStat;
}

/** Opened at least this often: one open is a visit, two is a habit worth suggesting. */
export const MIN_PICKS_FOR_SUGGESTED = 2;

/**
 * The empty box's two lists from what the person opened: "Recent", the last rows opened, newest
 * first, and "Suggested", their habits (opened more than once) that are not already in Recent,
 * strongest first by frecency.
 */
export function homeLists(
  rows: readonly RememberedRow[],
  now: Date,
  limits: { readonly recent: number; readonly suggested: number },
): { readonly recent: readonly SearchResult[]; readonly suggested: readonly SearchResult[] } {
  const byNewest = [...rows].sort((a, b) => b.stat.lastPickedAt.getTime() - a.stat.lastPickedAt.getTime());
  const recent = byNewest.slice(0, limits.recent);
  const shown = new Set(recent.map((row) => row.result.href));
  const suggested = rows
    .filter((row) => row.stat.pickCount >= MIN_PICKS_FOR_SUGGESTED && !shown.has(row.result.href))
    .map((row) => ({ row, weight: frecency(row.stat, now) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limits.suggested)
    .map(({ row }) => row.result);
  return { recent: recent.map((row) => row.result), suggested };
}

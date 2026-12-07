/**
 * Fractional ranking for manual ordering (Projects tasks, statuses, sections, spaces; CRM boards,
 * groups and items; tasks a sibling app makes through pm-bridge). Ranks are base-62 strings that
 * sort lexicographically (`ORDER BY position COLLATE "C"`), so moving one item writes one row.
 * Wraps the `fractional-indexing` package. Every app that reads stored positions and makes a new
 * one goes through here, never through the package directly.
 *
 * Neighbour ranks read from the database may not be valid keys for that package (rows written
 * outside the app, such as `z00023`). The package throws "invalid order key" on those, which
 * blocked every new task in the project. Each neighbour is first swapped for a valid key on the
 * correct side of it, so new ranks still sort after (or before) the odd row.
 */
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/** The largest integer key the package allows: `z` and 26 more digits. */
const MAX_KEY = `z${'z'.repeat(26)}`;

/** True when `key` is a rank the package accepts as a neighbour. */
export function isRank(key: string): boolean {
  try {
    generateKeyBetween(key, null);
    return true;
  } catch {
    return false;
  }
}

/** Integer part length the head character asks for (`a`→2 … `z`→27, `Z`→2 … `A`→27). */
function integerLength(head: string): number {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  if (head >= 'A' && head <= 'Z') return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  return 0;
}

/** A valid key at or above `key`, so a rank placed after it still sorts after the original. */
function floorOf(key: string): string {
  if (isRank(key)) return key;
  if (/^[0-9A-Za-z]+$/.test(key)) {
    const length = integerLength(key[0]!);
    const padded = key.length < length ? key.padEnd(length, '0') : key.endsWith('0') ? `${key}1` : key;
    if (padded >= key && isRank(padded)) return padded;
  }
  return MAX_KEY;
}

/** A valid key below `key`, so a rank placed before it still sorts before the original. */
function ceilingOf(key: string): string {
  if (isRank(key)) return key;
  return generateKeyBetween(null, floorOf(key));
}

const lower = (key: string | null | undefined): string | null => (key == null ? null : floorOf(key));
const upper = (key: string | null | undefined): string | null => (key == null ? null : ceilingOf(key));

/** A rank strictly between `before` and `after` (either may be null for an open end). */
export function rankBetween(before: string | null | undefined, after: string | null | undefined): string {
  const lo = lower(before);
  const hi = upper(after);
  if (lo !== null && hi !== null && lo >= hi) {
    // Out-of-order neighbours (concurrent edits): fall back to just after `lo`.
    return generateKeyBetween(lo, null);
  }
  return generateKeyBetween(lo, hi);
}

/** A rank after the last item (append). */
export function rankAfter(last: string | null | undefined): string {
  return generateKeyBetween(lower(last), null);
}

/** A rank before the first item (prepend). */
export function rankBefore(first: string | null | undefined): string {
  return generateKeyBetween(null, upper(first));
}

/** `count` evenly spread ranks between two bounds (bulk insert, template instantiation). */
export function ranksBetween(
  count: number,
  before: string | null = null,
  after: string | null = null,
): string[] {
  if (count <= 0) return [];
  const lo = lower(before);
  const hi = upper(after);
  if (lo !== null && hi !== null && lo >= hi) return generateNKeysBetween(lo, null, count);
  return generateNKeysBetween(lo, hi, count);
}

/** Compare ranks the way Postgres `COLLATE "C"` does (byte order). */
export function compareRank(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Rank for dropping an item at `index` in an already-sorted list of ranks (the moved item
 * must not be in `ranks`). Used by drag and drop: `rankForIndex(siblings.map(s => s.position), dropIndex)`.
 */
export function rankForIndex(ranks: readonly string[], index: number): string {
  const clamped = Math.max(0, Math.min(index, ranks.length));
  return rankBetween(clamped > 0 ? ranks[clamped - 1] : null, clamped < ranks.length ? ranks[clamped] : null);
}

import { queryWords } from './query';
import type { SearchKind, SearchResult } from './types';

/** How well one word matched, best first. A whole query scores the sum over its words. */
const SCORE_TITLE_EXACT = 100;
const SCORE_TITLE_START = 80;
const SCORE_TITLE_WORD_START = 60;
const SCORE_TITLE_INSIDE = 40;
const SCORE_OTHER_TEXT = 20;
/** Added when the title is the whole query, so "Mahco" comes before "Mahco Inc". */
const BONUS_WHOLE_TITLE = 50;

/**
 * Ties go to the things people look for most: an app or a page first, then the companies and
 * people, then the documents that mention them.
 */
const KIND_ORDER: readonly SearchKind[] = [
  'app',
  'page',
  'customer',
  'vendor',
  'person',
  'job',
  'project',
  'product',
  'kit',
  'order',
  'work_order',
  'invoice',
  'bill',
  'board',
  'task',
  'item',
];

/** At most this share of the list may be one kind, so 20 orders never push the customer out. */
const MAX_SHARE_PER_KIND = 0.5;

function scoreWord(title: string, other: string, word: string): number {
  if (title === word) return SCORE_TITLE_EXACT;
  if (title.startsWith(word)) return SCORE_TITLE_START;
  const at = title.indexOf(word);
  if (at > 0) {
    // A word start: the character before is not a letter or a digit ("Acme Mahco", "SKU-1042").
    return /[\p{L}\p{N}]/u.test(title.charAt(at - 1)) ? SCORE_TITLE_INSIDE : SCORE_TITLE_WORD_START;
  }
  return other.includes(word) ? SCORE_OTHER_TEXT : 0;
}

/**
 * How well a row answers a query. 0 means it does not: every word of the query has to be found in
 * the title, the subtitle or the keywords, in any order and any case.
 */
export function scoreMatch(result: SearchResult, query: string): number {
  const words = queryWords(query);
  if (words.length === 0) return 0;
  const title = result.title.toLowerCase();
  const other = `${result.subtitle ?? ''} ${(result.keywords ?? []).join(' ')}`.toLowerCase();
  let total = 0;
  for (const word of words) {
    const score = scoreWord(title, other, word);
    if (score === 0) return 0;
    total += score;
  }
  return title === words.join(' ') ? total + BONUS_WHOLE_TITLE : total;
}

function kindRank(kind: SearchKind): number {
  const at = KIND_ORDER.indexOf(kind);
  return at === -1 ? KIND_ORDER.length : at;
}

/**
 * The rows to show for a query: only those that match, best first, each link once, at most `limit`.
 * No single kind takes more than half the list while other kinds still have matches.
 */
export function rankResults(
  results: readonly SearchResult[],
  query: string,
  limit: number,
): readonly SearchResult[] {
  const seen = new Set<string>();
  const scored: { readonly result: SearchResult; readonly score: number }[] = [];
  for (const result of results) {
    if (seen.has(result.href)) continue;
    const score = scoreMatch(result, query);
    if (score === 0) continue;
    seen.add(result.href);
    scored.push({ result, score: score + (result.boost ?? 0) });
  }
  const sorted = scored.toSorted(
    (a, b) =>
      b.score - a.score ||
      kindRank(a.result.kind) - kindRank(b.result.kind) ||
      a.result.title.localeCompare(b.result.title, undefined, { numeric: true, sensitivity: 'base' }),
  );

  const perKind = Math.max(1, Math.floor(limit * MAX_SHARE_PER_KIND));
  const counts = new Map<SearchKind, number>();
  const kept: SearchResult[] = [];
  const held: SearchResult[] = [];
  for (const { result } of sorted) {
    const count = counts.get(result.kind) ?? 0;
    if (count >= perKind) {
      held.push(result);
      continue;
    }
    counts.set(result.kind, count + 1);
    kept.push(result);
  }
  // Fewer kinds than room: the rows that were held back fill the rest, still best first.
  return [...kept.slice(0, limit), ...held].slice(0, limit);
}

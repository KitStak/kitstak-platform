import type { SearchApp, SearchKind } from '@/lib/search/types';

export const SEARCH_LOG_ENDPOINT = '/api/search/log';

/** One finished search: what was typed, how many records came back, and the row opened (if any). */
export interface SearchReport {
  readonly q: string;
  /** Records the server found. 0 is a miss: the list of misses says what to build next. */
  readonly count: number;
  readonly picked: { readonly app: SearchApp; readonly kind: SearchKind; readonly position: number } | null;
}

/**
 * Tells the server how a search ended. Nothing waits for it and a failure changes nothing for the
 * person: `keepalive` lets it finish while the page moves on to the record that was opened.
 */
export function reportSearch(report: SearchReport): void {
  void fetch(SEARCH_LOG_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    keepalive: true,
  }).catch(() => {
    // The log is for tuning the search. Losing a line of it is not worth a word to the person.
  });
}

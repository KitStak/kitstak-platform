import type { SearchApp, SearchKind } from '@/lib/search/types';

export const SEARCH_LOG_ENDPOINT = '/api/search/log';

/** One finished search: what was typed, how many records came back, and the row opened (if any). */
export interface SearchReport {
  readonly q: string;
  /** Records the server found. 0 is a miss: the list of misses says what to build next. */
  readonly count: number;
  readonly picked: PickedRow | null;
}

/** The row that was opened. Its link and title are kept so the search can rank it and list it as Recent. */
export interface PickedRow {
  readonly app: SearchApp;
  readonly kind: SearchKind;
  readonly position: number;
  readonly href: string;
  readonly title: string;
  readonly subtitle: string | null;
}

/** A row opened from the "Recent" list: nothing was typed. */
export interface RecentReport {
  readonly recent: true;
  readonly picked: PickedRow;
}

/**
 * Tells the server how a search ended. Nothing waits for it and a failure changes nothing for the
 * person: `keepalive` lets it finish while the page moves on to the record that was opened.
 */
export function reportSearch(report: SearchReport | RecentReport): void {
  void fetch(SEARCH_LOG_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    keepalive: true,
  }).catch(() => {
    // The log is for tuning the search. Losing a line of it is not worth a word to the person.
  });
}

export const SEARCH_HISTORY_ENDPOINT = '/api/search/history';

/** Deletes what the search remembers about this person. true when the server did it. */
export async function clearSearchHistory(): Promise<boolean> {
  try {
    const response = await fetch(SEARCH_HISTORY_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return response.ok;
  } catch {
    return false;
  }
}

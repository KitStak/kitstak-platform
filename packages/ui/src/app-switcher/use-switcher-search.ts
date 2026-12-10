'use client';
/**
 * Asks the Portal search (`POST <portal>/api/search`) for the records that match what is typed in
 * the app switcher. The request carries the shared session cookie (`credentials: 'include'`), and
 * the Portal answers only the KitStak app origins (CORS). The text goes in the body, never the
 * address, so a customer's name does not land in a log. Each keystroke cancels the request before it.
 */
import * as React from 'react';
import {
  MIN_RECORD_QUERY_LENGTH,
  cleanQuery,
  readSearchAnswer,
  trimSlash,
  type SwitcherSearchResult,
} from './model';

/** The pause after the last keystroke before the Portal is asked. */
const DEBOUNCE_MS = 250;
const SEARCH_FAILED = 'Could not search your records right now. Your apps still open.';

export interface SwitcherSearch {
  /** 'idle': too little typed. 'loading': asked, no answer yet. 'done' and 'error': answered. */
  readonly status: 'idle' | 'loading' | 'done' | 'error';
  readonly results: readonly SwitcherSearchResult[];
  readonly error: string | null;
}

const IDLE: SwitcherSearch = { status: 'idle', results: [], error: null };

interface Answer {
  readonly query: string;
  readonly results: readonly SwitcherSearchResult[];
  readonly error: string | null;
}

/** `enabled` false (billing only, or the popup closed) asks nothing. */
export function useSwitcherSearch(portalUrl: string, raw: string, enabled: boolean): SwitcherSearch {
  const typed = cleanQuery(raw);
  const query = enabled && typed.length >= MIN_RECORD_QUERY_LENGTH ? typed : null;
  const endpoint = `${trimSlash(portalUrl)}/api/search`;
  const [answer, setAnswer] = React.useState<Answer | null>(null);

  React.useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(endpoint, {
        method: 'POST',
        mode: 'cors',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: query }),
        signal: controller.signal,
      })
        .then(async (response) => {
          const body = readSearchAnswer(await response.json());
          if (body === null) throw new Error('The search answer was not in the expected shape.');
          setAnswer({
            query,
            results: body.ok ? body.results : [],
            error: body.ok ? null : (body.error ?? SEARCH_FAILED),
          });
        })
        .catch((error: unknown) => {
          // A newer keystroke took over: its own request reports.
          if (controller.signal.aborted) return;
          console.error('[app-switcher] search request failed', error);
          setAnswer({ query, results: [], error: SEARCH_FAILED });
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [endpoint, query]);

  if (query === null) return IDLE;
  if (answer === null || answer.query !== query) {
    // Rows of the last answer stay while the next loads, so the list does not flash.
    return { status: 'loading', results: answer?.results ?? [], error: null };
  }
  return { status: answer.error ? 'error' : 'done', results: answer.results, error: answer.error };
}

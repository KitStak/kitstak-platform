'use client';
import { useEffect, useState } from 'react';
import { readApiError } from '@kitstak/contracts/api-error';
import { recordQuery } from '@/lib/search/query';
import type { SearchApp, SearchResponse, SearchResult } from '@/lib/search/types';

/** The pause after the last keystroke before the server is asked. */
const DEBOUNCE_MS = 250;
export const SEARCH_ENDPOINT = '/api/search';
const SEARCH_FAILED = 'Search is not working right now. Your apps are still below.';

export interface RecordSearch {
  /** 'idle': too little typed. 'loading': asked, no answer yet. 'done' and 'error': answered. */
  readonly status: 'idle' | 'loading' | 'done' | 'error';
  /** The rows of the last answer. Kept while the next answer loads, so the list does not flash. */
  readonly results: readonly SearchResult[];
  /** The query `results` belong to. */
  readonly answeredQuery: string | null;
  readonly error: string | null;
  /** Apps that could not be searched for this answer. */
  readonly failed: readonly SearchApp[];
  /** What the box may complete the answered query to, from past searches. */
  readonly completion: string | null;
}

const IDLE: RecordSearch = {
  status: 'idle',
  results: [],
  answeredQuery: null,
  error: null,
  failed: [],
  completion: null,
};

/** The last answer the server gave, and the query it was for. */
interface Answer {
  readonly query: string;
  readonly results: readonly SearchResult[];
  readonly error: string | null;
  readonly failed: readonly SearchApp[];
  readonly completion: string | null;
}
function isSearchResponse(value: unknown): value is SearchResponse {
  if (typeof value !== 'object' || value === null) return false;
  const body = value as { ok?: unknown; results?: unknown };
  return typeof body.ok === 'boolean' && Array.isArray(body.results);
}

/**
 * Records and pages that match what is typed in the home page box. It asks the search endpoint a
 * moment after the last keystroke and drops the answer to any earlier keystroke. The text goes in
 * the request body, never the address, so a customer's name does not end up in a server log.
 */
export function useRecordSearch(rawQuery: string): RecordSearch {
  const query = recordQuery(rawQuery);
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(SEARCH_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: query }),
        signal: controller.signal,
      })
        .then(async (response) => {
          const body: unknown = await response.json();
          if (!isSearchResponse(body)) throw new Error('The search answer was not in the expected shape.');
          // The server's sentence, whether it came as the error object or as the older plain string.
          const refused = body.ok || body.error === undefined ? null : readApiError(response.status, body);
          setAnswer(
            body.ok
              ? {
                  query,
                  results: body.results,
                  error: null,
                  failed: body.failed ?? [],
                  completion: typeof body.completion === 'string' ? body.completion : null,
                }
              : {
                  query,
                  results: [],
                  error: refused?.message ?? SEARCH_FAILED,
                  failed: [],
                  completion: null,
                },
          );
        })
        .catch((error: unknown) => {
          // A newer keystroke took over: its own request reports.
          if (controller.signal.aborted) return;
          console.error('[portal] search request failed', error);
          setAnswer({ query, results: [], error: SEARCH_FAILED, failed: [], completion: null });
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  if (query === null) return IDLE;
  // Still waiting for this query: the rows of the last answer stay up so the list does not flash.
  // The last completion stays up while the next answer loads, as long as the box still continues it.
  if (answer === null || answer.query !== query) {
    return {
      status: 'loading',
      results: answer?.results ?? [],
      answeredQuery: answer?.query ?? null,
      error: null,
      failed: [],
      completion: answer?.completion ?? null,
    };
  }
  if (answer.error !== null)
    return {
      status: 'error',
      results: [],
      answeredQuery: query,
      error: answer.error,
      failed: [],
      completion: null,
    };
  return {
    status: 'done',
    results: answer.results,
    answeredQuery: query,
    error: null,
    failed: answer.failed,
    completion: answer.completion,
  };
}

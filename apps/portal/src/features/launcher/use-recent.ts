'use client';
import { useCallback, useEffect, useState } from 'react';
import type { HomeListsResponse, SearchResult } from '@/lib/search/types';

export const RECENT_ENDPOINT = '/api/search/recent';

function isHomeLists(value: unknown): value is HomeListsResponse {
  if (typeof value !== 'object' || value === null) return false;
  const body = value as { ok?: unknown; results?: unknown; suggested?: unknown };
  return (
    typeof body.ok === 'boolean' &&
    Array.isArray(body.results) &&
    (body.suggested === undefined || Array.isArray(body.suggested))
  );
}

export interface HomeLists {
  /** The rows this person opened last, newest first. */
  readonly recent: readonly SearchResult[];
  /** Rows they open again and again that are not in `recent`. */
  readonly suggested: readonly SearchResult[];
  /** Empties both lists now, after the history was cleared. */
  readonly forget: () => void;
}

const EMPTY: readonly SearchResult[] = [];

/**
 * What this person opened lately and opens often, for the empty box. Asked each time `wanted` turns
 * true (the empty box got the focus), so a row opened a moment ago is there. A failure is a short
 * list, not a message: the box simply has nothing to offer.
 */
export function useRecent(wanted: boolean): HomeLists {
  const [lists, setLists] = useState<{ recent: readonly SearchResult[]; suggested: readonly SearchResult[] }>(
    { recent: EMPTY, suggested: EMPTY },
  );

  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    fetch(RECENT_ENDPOINT, { signal: controller.signal })
      .then(async (response) => {
        const body: unknown = await response.json();
        if (isHomeLists(body) && body.ok)
          setLists({ recent: body.results, suggested: body.suggested ?? EMPTY });
      })
      .catch(() => {
        // Nothing to offer this time. Typing still works.
      });
    return () => controller.abort();
  }, [wanted]);

  const forget = useCallback(() => setLists({ recent: EMPTY, suggested: EMPTY }), []);
  return { recent: lists.recent, suggested: lists.suggested, forget };
}

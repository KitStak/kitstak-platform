import type { Module } from '@kitstak/entitlements';

/** Where a result lives: one of the apps, or the Portal itself (billing, settings). */
export type SearchApp = Module | 'portal';

/**
 * What a result is. The list is closed so the box can pick an icon and a label for each, and so the
 * ranking can break ties the same way every time.
 */
export type SearchKind =
  | 'app'
  | 'page'
  /** The row that asks what is typed as a question. The box adds it; no app returns one. */
  | 'question'
  | 'customer'
  | 'vendor'
  | 'person'
  | 'job'
  | 'order'
  | 'product'
  | 'kit'
  | 'work_order'
  | 'invoice'
  | 'bill'
  | 'project'
  | 'task'
  | 'board'
  | 'item';

/** One row under the search box. `href` is absolute for a record in an app, a path for a Portal page. */
export interface SearchResult {
  /** Unique within its app and kind. */
  readonly id: string;
  readonly app: SearchApp;
  readonly kind: SearchKind;
  readonly title: string;
  readonly subtitle: string | null;
  readonly href: string;
  /** Extra words a row answers to ("margin" for the Profit page). Never shown. */
  readonly keywords?: readonly string[];
}

/** What the search endpoint answers with. */
export interface SearchResponse {
  readonly ok: boolean;
  readonly results: readonly SearchResult[];
  /** Apps that could not be searched this time. Their rows are missing, so "nothing" may not be true. */
  readonly failed?: readonly SearchApp[];
  /** Set when `ok` is false: one plain sentence for the person. */
  readonly error?: string;
}

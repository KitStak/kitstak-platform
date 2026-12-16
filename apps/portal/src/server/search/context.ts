/**
 * What every search source is handed: who is asking, for which organization, and what they typed.
 * The endpoint builds it from the session, never from the request body, so a person can only ever
 * search the organization they are signed in to.
 */
import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { Module } from '@kitstak/entitlements';
import { likePattern, queryWords } from '@/lib/search/query';
import type { SearchResult } from '@/lib/search/types';
import type { KitstakPgExecutor } from '@kitstak/db/client-pg';

export interface SearchContext {
  /** The search pool, or the time limited transaction one app runs in (src/server/search/db.ts). */
  readonly db: KitstakPgExecutor;
  readonly orgId: string;
  readonly orgSlug: string;
  readonly userId: string;
  /** The person's full organization role list ('owner', 'admin', 'member', ...). */
  readonly orgRoleRaw: string;
  /** The cleaned query (lib/search/query.ts). */
  readonly query: string;
  /** Only the server's history reader supplies a persisted route reference. */
  readonly remembered?: { key: string; parent: string };
  /** Origin of each app, without a trailing slash. */
  readonly appUrl: Readonly<Record<Module, string>>;
}

/** One app's records and pages for a query. A source checks the app's own access rules itself. */
export type SearchSource = (ctx: SearchContext) => Promise<readonly SearchResult[]>;

/** How many rows one kind of record may add before ranking. */
export const ROWS_PER_KIND = 8;

/**
 * WHERE fragment: every word of the query is found in at least one of `fields`, in any order and
 * any case. The same rule the ranking applies afterwards. Words are bound parameters. Each column
 * is compared on its own (not glued together first), so a trigram index on a column can be used.
 */
export function matchesQuery(query: string, fields: readonly SQL[]): SQL {
  const words = queryWords(query);
  return sql`(${sql.join(
    words.map((word) => {
      const pattern = likePattern(word);
      return sql`(${sql.join(
        fields.map((field) => sql`${field} ilike ${pattern}`),
        sql` or `,
      )})`;
    }),
    sql` and `,
  )})`;
}

/**
 * ORDER BY fragment that puts the rows the ranking likes most first: the name that is exactly what
 * was typed, then names that start with it. Without it a list sorted by name is cut to
 * `ROWS_PER_KIND` before ranking, and "Co-Pack" behind eight earlier "…co…" names is never seen.
 */
export function bestFirst(query: string, name: SQL): SQL {
  const startsWith = likePattern(query).slice(1);
  return sql`(lower(${name}) = ${query.toLowerCase()}) desc nulls last, (${name} ilike ${startsWith}) desc nulls last`;
}

/**
 * What is safe to log about a failed search. The database error's own message carries the bound
 * values, and one of them is the typed text (often a customer's name), so the message and the
 * error object itself never go to the log: only what kind of error it was.
 */
export function errorTag(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown error';
  const { name, code, cause } = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } };
  const pgCode = typeof code === 'string' ? code : typeof cause?.code === 'string' ? cause.code : null;
  return [typeof name === 'string' ? name : 'Error', pgCode].filter(Boolean).join(' ');
}

/** A value from a row as trimmed text, or null when it is empty or not text. */
export function text(value: unknown): string | null {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** "Mahco · Active": the parts that are there, joined. null when none is. */
export function subtitleOf(...parts: readonly unknown[]): string | null {
  const shown = parts.map(text).filter((part): part is string => part !== null);
  return shown.length > 0 ? shown.join(' · ') : null;
}

/** "on_hold" reads "On hold". */
export function label(value: unknown): string | null {
  const raw = text(value);
  if (raw === null) return null;
  const words = raw.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Extra matched text a row answers to but does not show (a PO number, a kit SKU). */
export function keywordsOf(...parts: readonly unknown[]): { readonly keywords?: readonly string[] } {
  const words = parts.map(text).filter((part): part is string => part !== null);
  return words.length > 0 ? { keywords: words } : {};
}

/** Replace only the text predicate. Tenant, live grants and visibility remain in the original query. */
export function matchesRecord(ctx: SearchContext, key: SQL, fields: readonly SQL[], parent?: SQL): SQL {
  const ref = ctx.remembered;
  if (!ref) return matchesQuery(ctx.query, fields);
  const exact = sql`(${key})::text = ${ref.key}`;
  return parent ? sql`(${exact} and (${parent})::text = ${ref.parent})` : exact;
}

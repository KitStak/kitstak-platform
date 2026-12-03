import { normalizeQuery } from './query';
import type { SearchApp, SearchKind } from './types';

const APPS: readonly SearchApp[] = ['portal', 'crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'];
const KINDS: readonly SearchKind[] = [
  'app',
  'page',
  'question',
  'customer',
  'vendor',
  'person',
  'job',
  'order',
  'product',
  'kit',
  'work_order',
  'invoice',
  'bill',
  'project',
  'task',
  'board',
  'item',
];
const MAX_RESULT_COUNT = 1000;
const MAX_POSITION = 100;

/** A finished search, checked: safe to write to the search log as it is. */
export interface CleanSearchReport {
  readonly query: string;
  readonly resultCount: number;
  readonly picked: { readonly app: SearchApp; readonly kind: SearchKind; readonly position: number } | null;
}

function wholeNumber(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function parsePicked(value: unknown): CleanSearchReport['picked'] | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return undefined;
  const raw = value as { app?: unknown; kind?: unknown; position?: unknown };
  const app = APPS.find((known) => known === raw.app);
  const kind = KINDS.find((known) => known === raw.kind);
  const position = wholeNumber(raw.position, MAX_POSITION);
  if (app === undefined || kind === undefined || position === null) return undefined;
  return { app, kind, position };
}

/**
 * Reads what the browser sent about a finished search. null when any part is not what the box
 * sends: the log takes only a cleaned query, a count, and names from the closed lists above, so
 * nothing a page could make up ends in the table as free text beyond the query itself.
 */
export function parseSearchReport(body: unknown): CleanSearchReport | null {
  if (typeof body !== 'object' || body === null) return null;
  const raw = body as { q?: unknown; count?: unknown; picked?: unknown };
  const query = normalizeQuery(raw.q);
  const resultCount = wholeNumber(raw.count, MAX_RESULT_COUNT);
  const picked = parsePicked(raw.picked);
  if (query === null || resultCount === null || picked === undefined) return null;
  return { query, resultCount, picked };
}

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

const MAX_HREF_LENGTH = 500;
const MAX_TITLE_LENGTH = 200;

/** The row that was opened, kept so the search can rank it and list it under "Recent". */
export interface PickedLink {
  readonly href: string;
  readonly title: string;
  readonly subtitle: string | null;
}

/** A finished search, checked: safe to write to the search log as it is. */
export interface CleanSearchReport {
  /** null for a row opened from the "Recent" list: nothing was typed, so there is no search to log. */
  readonly query: string | null;
  readonly resultCount: number;
  readonly picked: {
    readonly app: SearchApp;
    readonly kind: SearchKind;
    readonly position: number;
    /** Only for a record or a page: an app or a question is not remembered. null when the box sent none. */
    readonly link: PickedLink | null;
  } | null;
}

/** Kinds that are not remembered as something the person opened: an app has its tile, a question no page. */
const FORGOTTEN_KINDS: readonly SearchKind[] = ['app', 'question'];

/** A path in the Portal, or an address with a web scheme. Never `javascript:`, `data:` or `//host`. */
function isOpenableHref(href: string): boolean {
  if (href.length === 0 || href.length > MAX_HREF_LENGTH || /[\u0000-\u001f\u007f\s]/.test(href))
    return false;
  return (href.startsWith('/') && !href.startsWith('//')) || /^https?:\/\//i.test(href);
}

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > 0 ? clean.slice(0, max).trim() : null;
}

function parseLink(raw: { href?: unknown; title?: unknown; subtitle?: unknown }): PickedLink | null {
  const title = shortText(raw.title, MAX_TITLE_LENGTH);
  if (typeof raw.href !== 'string' || !isOpenableHref(raw.href) || title === null) return null;
  return { href: raw.href, title, subtitle: shortText(raw.subtitle, MAX_TITLE_LENGTH) };
}

function wholeNumber(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null;
}

function parsePicked(value: unknown): CleanSearchReport['picked'] | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return undefined;
  const raw = value as {
    app?: unknown;
    kind?: unknown;
    position?: unknown;
    href?: unknown;
    title?: unknown;
    subtitle?: unknown;
  };
  const app = APPS.find((known) => known === raw.app);
  const kind = KINDS.find((known) => known === raw.kind);
  const position = wholeNumber(raw.position, MAX_POSITION);
  if (app === undefined || kind === undefined || position === null) return undefined;
  return { app, kind, position, link: FORGOTTEN_KINDS.includes(kind) ? null : parseLink(raw) };
}

/**
 * Reads what the browser sent about a finished search. null when any part is not what the box
 * sends: the log takes only a cleaned query, a count, and names from the closed lists above, so
 * nothing a page could make up ends in the table as free text beyond the query itself.
 */
export function parseSearchReport(body: unknown): CleanSearchReport | null {
  if (typeof body !== 'object' || body === null) return null;
  const raw = body as { q?: unknown; count?: unknown; picked?: unknown; recent?: unknown };
  const picked = parsePicked(raw.picked);
  if (raw.recent === true) return picked?.link ? { query: null, resultCount: 0, picked } : null;
  const query = normalizeQuery(raw.q);
  const resultCount = wholeNumber(raw.count, MAX_RESULT_COUNT);
  if (query === null || resultCount === null || picked === undefined) return null;
  return { query, resultCount, picked };
}

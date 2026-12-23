/**
 * Answers an API route sends that are not the plain `{ data }` envelope: a list with paging facts
 * next to it, and a CSV download. These were copied in `server/http/api.ts` of Pulse and Ledger.
 * They hold no rule about who may call a route: that is `./route-runner` and `./request-guards`.
 */
import { NextResponse } from 'next/server';

const META = Symbol('kitstak.api.meta');

export interface WithMeta<T> {
  readonly [META]: Readonly<Record<string, unknown>>;
  readonly data: T;
}

/** A list answer with paging facts next to it: `{ data, meta }` (meta is never inside `data`). */
export function withMeta<T>(data: T, meta: Readonly<Record<string, unknown>>): WithMeta<T> {
  return { [META]: meta, data };
}

function isWithMeta(value: unknown): value is WithMeta<unknown> {
  return typeof value === 'object' && value !== null && META in value;
}

/** The JSON body of a success: `{ data, meta }` for a `withMeta` answer, `{ data }` for anything else. Nothing becomes `null`. */
export function successBody(data: unknown): { data: unknown; meta?: Readonly<Record<string, unknown>> } {
  return isWithMeta(data) ? { data: data.data ?? null, meta: data[META] } : { data: data ?? null };
}

/** Safe file name part: letters, digits, dot, dash and underscore only. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'export.csv';
}

/**
 * A CSV file download. Adds the byte order mark Excel needs and never lets the browser cache it.
 * `body` is the finished CSV text (CRLF line ends, formula guard already applied by the writer).
 */
export function csvResponse(fileName: string, body: string): NextResponse {
  const withBom = body.startsWith('\uFEFF') ? body : `\uFEFF${body}`;
  return new NextResponse(withBom, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeFileName(fileName)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

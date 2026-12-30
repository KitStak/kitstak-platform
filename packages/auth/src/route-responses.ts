/**
 * Answers an API route sends that are not the plain `{ data }` envelope: a list with paging facts
 * next to it, a CSV download and a file download. These were copied in `server/http/api.ts` of
 * Pulse, Ledger, Crew and Projects. Crew passes its own file name rules, so its downloads keep
 * the names they had.
 * They hold no rule about who may call a route: that is `./route-runner` and `./request-guards`.
 */
import { contentDisposition } from '@kitstak/contracts/content-disposition';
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

/**
 * The default file name rule: letters, digits, dot, dash and underscore only. Every rule here keeps
 * a name from closing the quoted `filename=` or starting a new header.
 */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'export.csv';
}

/** Each unsafe character becomes one underscore, with no fallback name (Crew CSV files). */
export function underscoredFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** As `underscoredFileName`, but spaces stay (Crew card copies). */
export function underscoredFileNameWithSpaces(name: string): string {
  return name.replace(/[^A-Za-z0-9._ -]/g, '_');
}

export { contentDisposition };

export interface FileAnswer {
  readonly fileName: string;
  readonly contentType: string;
  /** A stream is sent as it is produced ("Export everything"); bytes and text are sent whole. */
  readonly body: Uint8Array | string | ReadableStream<Uint8Array>;
  /** Show in the browser (a photo or PDF preview) instead of saving. */
  readonly inline?: boolean;
}

export interface FileResponseOptions {
  /** The file name rule. Default `safeFileName`. */
  readonly fileName?: (name: string) => string;
  /** Send the name as the person wrote it (`contentDisposition`), in place of the file name rule. */
  readonly keepName?: boolean;
  /** More headers, set last: one with the same name and letter case replaces the fixed header. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** A file download with a safe file name, never cached and never sniffed. */
export function fileResponse(file: FileAnswer, options: FileResponseOptions = {}): NextResponse {
  const { fileName = safeFileName, keepName = false, headers } = options;
  const body = file.body instanceof Uint8Array ? Buffer.from(file.body) : file.body;
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': keepName
        ? contentDisposition(file.fileName, file.inline)
        : `${file.inline ? 'inline' : 'attachment'}; filename="${fileName(file.fileName)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

export interface CsvResponseOptions {
  /** Put the byte order mark Excel needs in front, once. Default true. */
  readonly bom?: boolean;
  /** The file name rule. Default `safeFileName`. */
  readonly fileName?: (name: string) => string;
}

/**
 * A CSV file download. Adds the byte order mark Excel needs and never lets the browser cache it.
 * `body` is the finished CSV text (CRLF line ends, formula guard already applied by the writer).
 */
export function csvResponse(fileName: string, body: string, options: CsvResponseOptions = {}): NextResponse {
  const { bom = true, fileName: rule } = options;
  return fileResponse(
    {
      fileName,
      contentType: 'text/csv; charset=utf-8',
      body: !bom || body.startsWith('\uFEFF') ? body : `\uFEFF${body}`,
    },
    { fileName: rule },
  );
}

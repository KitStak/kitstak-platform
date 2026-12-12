/**
 * Customer code suggestions (fix list F-29). Every app that types the shared customer code (WMS
 * clients, Ledger customers, Pulse clients) suggests one code made the same way from the name, and
 * only a code no `core.customers` row of the org holds, live or archived: a deleted customer's code
 * stays reserved (ADR-009). Codes are compared without case, as WMS and Ledger compare them.
 *
 * A suggestion is only a starting value. The person can change it, and each app's save still checks
 * that the code is free.
 */
import { sql, type SQL } from 'drizzle-orm';
import { isUuid, rowsOf, type Executor } from './programs/executor';

/** Reads only: any Drizzle database, transaction or read handle with `execute`. */
export type CodeReader = Pick<Executor, 'execute'>;

const read = async <T>(db: CodeReader, statement: SQL): Promise<T[]> =>
  rowsOf<T>(await db.execute(statement));

/** Longest code any app accepts (the WMS rule is 2 to 20 letters, numbers, dash or underscore). */
export const CUSTOMER_CODE_MAX = 20;
/** Length of the part taken from the name. */
const BASE_MAX = 6;
/** Used when the name has no letters or numbers at all. */
const FALLBACK = 'CUST';

/**
 * The code a name suggests, before it is checked: the first word, upper case, letters and numbers
 * only, at most 6 characters ("Harbor Roast Collective" is HARBOR, the WMS rule). A first word
 * shorter than 2 characters takes the next words too ("A Plus Labs" is APLUS).
 */
export function customerCodeFromName(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length === 0) return FALLBACK;
  let base = words[0]!;
  for (let next = 1; base.length < 2 && next < words.length; next += 1) base += words[next]!;
  base = base.slice(0, BASE_MAX);
  return base.length >= 2 ? base : FALLBACK;
}

/**
 * The first of BASE, BASE2, BASE3 and on that `taken` (upper case codes) does not hold, never longer
 * than 20 characters. `separator` goes before the number (Pulse writes HARBOR-2). Null when every
 * number up to 999 is taken.
 */
export function firstFreeCode(
  base: string,
  taken: ReadonlySet<string>,
  separator: '' | '-' = '',
): string | null {
  const start = base.toUpperCase().slice(0, CUSTOMER_CODE_MAX);
  if (!taken.has(start)) return start;
  for (let n = 2; n < 1000; n += 1) {
    const tail = `${separator}${n}`;
    const candidate = `${start.slice(0, CUSTOMER_CODE_MAX - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Codes held in `core.customers` by the org that start like `base` (upper case), archived rows
 * included. One read, so a suggestion never loops over the database.
 */
export async function customerCodesLike(db: CodeReader, orgId: string, base: string): Promise<Set<string>> {
  if (!isUuid(orgId)) return new Set();
  // Room for the longest number tail ("-999"), which shortens a long base (firstFreeCode).
  const prefix = base.toUpperCase().slice(0, CUSTOMER_CODE_MAX - 4);
  const pattern = `${prefix.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const found = await read<{ code: string }>(
    db,
    sql`select upper(code) as code from core.customers where org_id = ${orgId}::uuid and upper(code) like ${pattern}`,
  );
  return new Set(found.map((row) => row.code));
}

export interface CustomerCodeSuggestion {
  /** The code the name gives before any check. */
  readonly base: string;
  /** A code no customer of the org holds, or null when none was found. */
  readonly code: string | null;
}

export interface SuggestOptions {
  /** The app's own codes that are not in `core.customers` (for example Pulse clients that are not shared). */
  readonly alsoTaken?: Iterable<string>;
  /** An app that makes its codes its own way (Pulse) passes its base; the default is `customerCodeFromName`. */
  readonly base?: string;
  readonly separator?: '' | '-';
}

/**
 * A free code for a new customer called `name`: free in `core.customers` for the org (live or
 * archived) and not in `alsoTaken`. Upper case.
 */
export async function suggestCustomerCode(
  db: CodeReader,
  orgId: string,
  name: string,
  options: SuggestOptions = {},
): Promise<CustomerCodeSuggestion> {
  const base = (options.base?.trim() || customerCodeFromName(name)).toUpperCase().slice(0, CUSTOMER_CODE_MAX);
  const taken = await customerCodesLike(db, orgId, base);
  for (const code of options.alsoTaken ?? []) taken.add(code.toUpperCase());
  return { base, code: firstFreeCode(base, taken, options.separator) };
}

/**
 * The `core.customers` row of the org that holds `code` without case, live first, or null. `exceptId`
 * is the customer being linked or edited, which may keep its own code.
 */
export async function customerCodeHolder(
  db: CodeReader,
  orgId: string,
  code: string,
  exceptId: string | null = null,
): Promise<{ id: string; code: string; name: string; archived: boolean } | null> {
  const typed = code.trim();
  if (!typed || !isUuid(orgId)) return null;
  const [held] = await read<{ id: string; code: string; name: string; archived: boolean }>(
    db,
    sql`select id::text as id, code, name, deleted_at is not null as archived
          from core.customers
         where org_id = ${orgId}::uuid and upper(code) = upper(${typed})
           and ${isUuid(exceptId) ? sql`id <> ${exceptId}::uuid` : sql`true`}
         order by deleted_at is not null, id
         limit 1`,
  );
  return held ?? null;
}

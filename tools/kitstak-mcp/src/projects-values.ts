/** Names to ids, dollars to cents and plain text to rich text, for the Projects tools. Pure. */
import type { Named, Person } from './projects-api.js';
import { Refusal } from './write-run.js';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The id of the one entry with this id or name. */
export function idOf(what: string, list: readonly Named[], wanted: string): string {
  const byId = list.find((entry) => entry.id === wanted);
  if (byId) return byId.id;
  const matches = list.filter((entry) => same(entry.name, wanted));
  if (matches.length === 1) return matches[0]!.id;
  throw new Refusal(
    matches.length === 0
      ? `No ${what} "${wanted}". There is: ${list.map((entry) => entry.name).join(', ') || 'none yet'}.`
      : `More than one ${what} is called "${wanted}". Use its id: ${matches.map((entry) => entry.id).join(', ')}.`,
  );
}

/** A person by email, or by a name only one person has. */
export function personOf(people: readonly Person[], wanted: string): string {
  const byEmail = people.find((person) => same(person.email, wanted));
  return byEmail ? byEmail.id : idOf('person', people, wanted);
}

/** `undefined` stays out of the request; `null` clears. */
export function optional<T, R>(value: T | null | undefined, map: (value: T) => R): R | null | undefined {
  if (value === undefined) return undefined;
  return value === null ? null : map(value);
}

/** $1,250.50 or 1250.5. A comma only between groups of three, so "1,5" is refused, never read as 15. */
const DOLLARS_RE = /^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;

/** Whole cents as text, worked out on the digits so no rounding can creep in. */
export function centsOf(value: string | number, what = 'amount'): string {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!DOLLARS_RE.test(text)) throw new Refusal(`Give the ${what} in dollars, like 1250.50.`);
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = text.replace(/[-$,]/g, '').split('.');
  const cents = `${whole}${fraction.padEnd(2, '0')}`.replace(/^0+(?=\d)/, '');
  return negative && cents !== '0' ? `-${cents}` : cents;
}

/** A unit price: up to 4 decimals, as text. */
const PRICE_RE = /^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/;

export function priceOf(value: string | number): string {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!PRICE_RE.test(text))
    throw new Refusal('Give the price in dollars with up to 4 decimals, like 1.9500.');
  return text.replace(/[$,]/g, '');
}

const QTY_RE = /^\d{1,8}(?:\.\d{1,3})?$/;

export function qtyOf(value: string | number): string {
  const text = typeof value === 'number' ? String(value) : value.trim();
  if (!QTY_RE.test(text)) throw new Refusal('Give the quantity as a number with up to 3 decimals, like 100.');
  return text;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Plain text as the paragraphs Projects stores. */
export function paragraphs(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

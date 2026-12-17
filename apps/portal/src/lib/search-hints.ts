/**
 * The rotating hints in the home page search box: things to type that the search finds today. Each
 * hint is the exact text to type, with nothing around it, because people type what they see. Some are
 * the organization's own customer names, the rest are pages every team has ("Invoices").
 *
 * Until the box can answer questions, no hint is a question: a sentence matches no record. The
 * question hints of the first version come back with the question phase of the search engine spec.
 */
import type { Module } from '@kitstak/entitlements';
import { APP_PAGES } from './search/pages';
import { MIN_RECORD_QUERY_LENGTH } from './search/query';

/** Names from the organization's own data. The list may be empty. */
export interface SearchHintNames {
  readonly customers: readonly string[];
}

/**
 * For a team with no names yet, and to round out the list. Each is part of a page title or keyword in
 * lib/search/pages.ts (a test holds that), so typing one finds the page for a person who can open it.
 */
export const GENERAL_HINTS: readonly string[] = [
  'Invoices',
  'Work orders',
  'Inventory',
  'Schedule',
  'My work',
  'Your account',
];

/** How many hints one visit rotates through. */
export const HINT_COUNT = 8;
/** At most this many are customer names, so the list also shows that pages can be found. */
export const MAX_NAMED_HINTS = 5;
/** A name longer than this would push the hint past the box. */
const MAX_NAME_LENGTH = 28;

function usable(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    // A name shorter than the record search reads would find nothing when typed.
    if (name.length < MIN_RECORD_QUERY_LENGTH || name.length > MAX_NAME_LENGTH || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * The hints for one visit, in the order they show: a few customer names and general examples, mixed.
 * `random` is a number in [0, 1) (Math.random by default), so a test can choose what it gets.
 */
export function buildSearchHints(
  names: SearchHintNames,
  random: () => number = Math.random,
  available?: readonly Module[],
): readonly string[] {
  const named = shuffled(usable(names.customers), random).slice(0, MAX_NAMED_HINTS);
  const taken = new Set(named.map((name) => name.toLowerCase()));
  const suggestions = available
    ? GENERAL_HINTS.filter((hint) =>
        APP_PAGES.some(
          (page) =>
            (page.app === 'portal' || available.includes(page.app)) &&
            page.title.toLowerCase().includes(hint.toLowerCase()),
        ),
      )
    : GENERAL_HINTS;
  const general = shuffled(suggestions, random)
    .filter((hint) => !taken.has(hint.toLowerCase()))
    .slice(0, HINT_COUNT - named.length);
  return shuffled([...named, ...general], random);
}

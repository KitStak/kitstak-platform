/** Shorter text matches too much to be useful, and would scan every table on the first keystroke. */
export const MIN_QUERY_LENGTH = 2;
/**
 * Records are searched from the third character on. Two characters match half of every table, and
 * the trigram indexes that make the search fast need three to work with. Apps still match at two.
 */
export const MIN_RECORD_QUERY_LENGTH = 3;
/** Nobody types a longer name; the cap keeps a pasted page of text out of the queries. */
export const MAX_QUERY_LENGTH = 80;

// Control characters (and DEL) never belong in a search and are dropped. Tab and line breaks are
// left for the whitespace step, so a pasted "john<newline>smith" stays two words.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000e-\u001f\u007f]/g;

/**
 * The text the search really runs: trimmed, inner spaces joined, control characters dropped, cut to
 * the limit. null when there is too little to search, or the value is not text at all (the endpoint
 * passes whatever the request body held).
 */
export function normalizeQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw
    .replace(CONTROL_CHARACTERS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH)
    .trim();
  return clean.length >= MIN_QUERY_LENGTH ? clean : null;
}

/** The cleaned text when it is long enough to search records with, else null. */
export function recordQuery(raw: unknown): string | null {
  const query = normalizeQuery(raw);
  return query !== null && query.length >= MIN_RECORD_QUERY_LENGTH ? query : null;
}

/** Every word adds a comparison per column per row. Nobody needs more to find a record. */
export const MAX_QUERY_WORDS = 6;

/** The query as lower case words, the first `MAX_QUERY_WORDS` of them. */
export function queryWords(query: string): readonly string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_WORDS);
}

/**
 * The query as an ILIKE pattern that matches anywhere in a column. `%`, `_` and `\` are escaped, so
 * a person who types "50%" finds "50%" and not everything. The value still goes to the database as
 * a bound parameter: this only stops it acting as a wildcard.
 */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

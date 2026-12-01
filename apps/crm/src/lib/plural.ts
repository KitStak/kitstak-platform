/**
 * The one place that turns a word into its plural ("Activity" → "Activities"). Board item words are
 * typed by people, so a word that is already plural ("Deals") is left alone. Pure.
 */

const IRREGULAR: Readonly<Record<string, string>> = {
  person: 'people',
  child: 'children',
  man: 'men',
  woman: 'women',
};

/** Keeps the first letter's case of the word it replaces. */
function matchCase(source: string, replacement: string): string {
  const first = source[0] ?? '';
  const isCapital = first !== first.toLowerCase();
  return isCapital ? `${replacement[0]?.toUpperCase() ?? ''}${replacement.slice(1)}` : replacement;
}

/** The plural of a word or phrase; only its last word changes. */
export function pluralOf(noun: string): string {
  const phrase = noun.trim();
  if (!phrase) return 'items';
  const split = phrase.lastIndexOf(' ') + 1;
  const head = phrase.slice(0, split);
  const word = phrase.slice(split);
  const irregular = IRREGULAR[word.toLowerCase()];
  if (irregular) return `${head}${matchCase(word, irregular)}`;
  if (/[^aeiou]y$/i.test(word)) return `${head}${word.slice(0, -1)}ies`;
  if (/(ss|us|x|z|ch|sh)$/i.test(word)) return `${head}${word}es`;
  if (/s$/i.test(word)) return `${head}${word}`;
  return `${head}${word}s`;
}

/** Singular or plural form for a count. */
export function pluralFor(noun: string, count: number): string {
  return count === 1 ? noun : pluralOf(noun);
}

/** "12 deals" / "1 deal". */
export function countOf(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${pluralFor(noun, count)}`;
}

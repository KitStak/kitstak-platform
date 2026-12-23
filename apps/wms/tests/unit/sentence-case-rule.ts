/**
 * UX-03: the sentence case rule the WMS label tests share. A label is in sentence case when no
 * word after the first starts with a capital, apart from short forms and product names.
 */

/** Words that keep their capitals anywhere in a label: short forms and product names. */
export const KEEPS_CAPITALS: ReadonlySet<string> = new Set([
  '3PL',
  'ATP',
  'SKU',
  'LP',
  'PO',
  'VAS',
  'Excel',
  '(ATP)',
]);

/** The words of a label that break sentence case: a capital after the first word. */
export function titleCaseWords(label: string, keepsCapitals: ReadonlySet<string> = KEEPS_CAPITALS): string[] {
  return label
    .split(/\s+/)
    .slice(1)
    .filter((word) => /^[^a-z]*[A-Z]/.test(word) && !keepsCapitals.has(word));
}

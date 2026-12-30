/**
 * UX-03: a label in sentence case, for the screen. "From LP Number" -> "From LP number".
 *
 * For labels that also have a life off the screen (the headings of a downloaded report, the
 * permission names of the shared catalog): those keep their own spelling and the screen shows this.
 */
export function screenLabel(label: string): string {
  return label.replace(/[A-Za-z]+/g, (word, at: number) =>
    at === 0 || /^[A-Z]{2,}s?$/.test(word) ? word : word.toLowerCase(),
  );
}
